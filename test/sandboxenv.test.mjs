// Docker environment fix: the in-sandbox environment script, its parser, and how the mod uses it.
// The script runs for real under bash against a fake Herdr Core (a copy of `cat` named herdr-core,
// blocked on a FIFO called "serve", so its command line is "herdr-core serve") and a fake `hc`
// beside it that does what `hc server restart --fresh` does: replace the core with one that has
// the caller's environment.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ENV_SCRIPT, envArgv, envOutcome, parseEnvCheck, describeDiff } from "../mods/docker-sbx/lib/sandboxenv.js";
import { assessProbe, compareEnv } from "../mods/docker-sbx/lib/authprobe.js";

const SECRET_PROXY = "http://user:hunter2pw@proxy.invalid:3128";
const linux = process.platform === "linux";

function fakeSandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hds-env-"));
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  fs.copyFileSync("/bin/cat", path.join(bin, "herdr-core"));
  fs.chmodSync(path.join(bin, "herdr-core"), 0o755);
  execFileSync("mkfifo", [path.join(dir, "serve")]);
  const session = `hds-test-unit-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  // Fake `hc server restart --fresh`: start a new core with this shell's environment, end the old one.
  fs.writeFileSync(path.join(bin, "hc"), `#!/bin/bash
printf '%s\\n' "$*" > "${dir}/hc-argv"
{ [ -n "\${HC_TERMINAL_ID+x}" ] && echo terminal-id-set || echo terminal-id-unset; echo "xdg=\${XDG_RUNTIME_DIR:-unset}"; } > "${dir}/hc-env"
old=$(cat "${dir}/core.pid")
( cd "${dir}" && exec setsid "${bin}/herdr-core" serve ) </dev/null >/dev/null 2>&1 &
echo $! > "${dir}/core.pid"
kill "$old" 2>/dev/null
echo '{"core":{}}'
`, { mode: 0o755 });
  // The "SSH-started" core: login environment, no proxy or certificate variables.
  const core = spawn(path.join(bin, "herdr-core"), ["serve"], { cwd: dir, detached: true, stdio: "ignore",
    env: { HOME: dir, PATH: "/usr/bin:/bin", HC_SESSION: session, XDG_RUNTIME_DIR: path.join(dir, "run") } });
  fs.writeFileSync(path.join(dir, "core.pid"), String(core.pid));
  // "Docker's exec session": what `sbx exec` gives (proxy, certificates, CODEX_HOME, BASH_ENV).
  const dockerEnv = { HOME: dir, PATH: "/usr/bin:/bin", HC_SESSION: session, HC_TERMINAL_ID: "t9",
    HTTPS_PROXY: SECRET_PROXY, https_proxy: SECRET_PROXY, HTTP_PROXY: SECRET_PROXY, http_proxy: SECRET_PROXY,
    SSL_CERT_FILE: "/etc/ssl/certs/ca-certificates.crt", CODEX_HOME: path.join(dir, ".codex"), BASH_ENV: "/dev/null" };
  const run = (mode, env = dockerEnv) => execFileSync("bash", ["-c", ENV_SCRIPT, "hds-env", mode], { env, encoding: "utf8", timeout: 20_000 });
  const cleanup = () => {
    for (const p of [core.pid, +fs.readFileSync(path.join(dir, "core.pid"), "utf8")]) { try { process.kill(p); } catch {} }
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { dir, session, run, dockerEnv, cleanup };
}

test("env script: check reports what the login-started core lacks, by name only", { skip: !linux && "needs /proc" }, () => {
  const s = fakeSandbox();
  try {
    const out = s.run("check");
    const r = parseEnvCheck(out);
    assert.ok(r.complete, out);
    assert.equal(r.result, "differs");
    assert.equal(r.before.state, "login");
    for (const n of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "SSL_CERT_FILE", "CODEX_HOME", "BASH_ENV"]) assert.ok(r.before.missing.includes(n), n);
    assert.equal(r.after, null, "check never refreshes");
    assert.ok(!fs.existsSync(path.join(s.dir, "hc-argv")), "check mode must not call hc");
    for (const leak of ["hunter2pw", "proxy.invalid", "ca-certificates", s.dir]) assert.ok(!out.includes(leak), `leaked ${leak}`);
  } finally { s.cleanup(); }
});

test("env script: refresh restarts the core with --fresh once, then finds nothing to do", { skip: !linux && "needs /proc" }, () => {
  const s = fakeSandbox();
  try {
    const out = s.run("refresh");
    const r = parseEnvCheck(out);
    assert.equal(r.result, "refreshed", out);
    assert.equal(r.refresh, "ok");
    assert.equal(r.after.state, "docker");
    assert.deepEqual([r.after.missing, r.after.differs, r.after.extra], [[], [], []]);
    assert.equal(fs.readFileSync(path.join(s.dir, "hc-argv"), "utf8").trim(), "server restart --fresh --json");
    const hcEnv = fs.readFileSync(path.join(s.dir, "hc-env"), "utf8");
    assert.match(hcEnv, /terminal-id-unset/, "hc refuses --fresh with Herdr's terminal identity");
    assert.match(hcEnv, new RegExp(`xdg=${path.join(s.dir, "run")}`), "the core's runtime folder is reused to find it");
    for (const leak of ["hunter2pw", "proxy.invalid"]) assert.ok(!out.includes(leak), `leaked ${leak}`);
    fs.rmSync(path.join(s.dir, "hc-argv"));
    const again = parseEnvCheck(s.run("refresh"));
    assert.equal(again.result, "ok");
    assert.ok(!fs.existsSync(path.join(s.dir, "hc-argv")), "no second restart");
    // Docker's environment changes (say a new proxy port): detected and refreshed again.
    const changed = parseEnvCheck(s.run("refresh", { ...s.dockerEnv, HTTPS_PROXY: "http://proxy.invalid:4000" }));
    assert.deepEqual(changed.before.differs, ["HTTPS_PROXY"]);
    assert.equal(changed.result, "refreshed");
  } finally { s.cleanup(); }
});

test("env script: no core, other sessions' cores are ignored", { skip: !linux && "needs /proc" }, () => {
  const s = fakeSandbox();
  try {
    const r = parseEnvCheck(s.run("refresh", { ...s.dockerEnv, HC_SESSION: "hds-test-unit-none" }));
    assert.equal(r.result, "no-core");
    assert.deepEqual(r.before, { core: null });
  } finally { s.cleanup(); }
});

test("envArgv: one fixed script, mode whitelisted, sandbox name the only input", () => {
  assert.deepEqual(envArgv("box").slice(0, 4), ["exec", "box", "bash", "-c"]);
  assert.deepEqual(envArgv("box").slice(-2), ["hds-env", "refresh"]);
  assert.deepEqual(envArgv("box", "check").slice(-1), ["check"]);
  assert.deepEqual(envArgv("box", "rm -rf /").slice(-1), ["refresh"]);
  assert.equal(envArgv("a").length, 7);
  assert.doesNotMatch(ENV_SCRIPT, /\bset -x\b|printf '%s=%s\\n' "\$n" "\$\{!n\}"|echo "\$\{!n\}"/);
});

// Windows: Herdr passes argv to CreateProcess with the MSVC quoting rules (as Rust's std does), and
// sbx.exe (Go) splits with the same rules. The script must survive that round trip unchanged.
function quoteWin(arg) {
  if (arg && !/[ \t\n\v"]/.test(arg)) return arg;
  let out = '"', bs = 0;
  for (const ch of arg) {
    if (ch === "\\") { bs++; continue; }
    if (ch === '"') { out += "\\".repeat(bs * 2 + 1) + '"'; bs = 0; continue; }
    out += "\\".repeat(bs) + ch; bs = 0;
  }
  return out + "\\".repeat(bs * 2) + '"';
}
function splitWin(line) {
  const args = []; let cur = "", inQ = false, have = false, i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === "\\") {
      let n = 0; while (line[i] === "\\") { n++; i++; }
      if (line[i] === '"') { cur += "\\".repeat(Math.floor(n / 2)); if (n % 2) { cur += '"'; i++; } }
      else cur += "\\".repeat(n);
      have = true; continue;
    }
    if (ch === '"') { if (inQ && line[i + 1] === '"') { cur += '"'; i += 2; continue; } inQ = !inQ; have = true; i++; continue; }
    if (!inQ && (ch === " " || ch === "\t")) { if (have) { args.push(cur); cur = ""; have = false; } i++; continue; }
    cur += ch; have = true; i++;
  }
  if (have) args.push(cur);
  return args;
}
test("cross-platform: the script argv survives Windows command-line quoting", () => {
  for (const argv of [envArgv("my-box"), envArgv("box", "check")]) {
    const line = ["sbx.exe", ...argv].map(quoteWin).join(" ");
    assert.deepEqual(splitWin(line).slice(1), argv);
  }
});

test("parseEnvCheck and envOutcome: every result has an honest message", () => {
  const side = (p, st, extra = "") => `${p}.core=10\n${p}.match=3\n${p}.missing=${st === "login" ? "HTTPS_PROXY SSL_CERT_FILE CODEX_HOME" : ""}\n${p}.differs=${extra}\n${p}.extra=\n${p}.other=\n${p}.state=${st}\n`;
  const x = stdout => ({ code: 0, stdout });
  assert.equal(envOutcome("b", x(side("before", "docker") + "result=ok\nend=ok\n")).ok, true);
  const refreshed = envOutcome("b", x(side("before", "login") + "refresh=ok\n" + side("after", "docker") + "result=refreshed\nend=ok\n"));
  assert.ok(refreshed.ok && refreshed.changed);
  assert.match(refreshed.text, /now uses Docker's environment.*missing HTTPS_PROXY, SSL_CERT_FILE, CODEX_HOME.*Running programs keep theirs/);
  const failed = envOutcome("b", x(side("before", "login") + "refresh=failed: hc: unknown flag\n" + side("after", "login") + "result=still-differs\nend=ok\n"));
  assert.ok(!failed.ok);
  assert.match(failed.text, /still runs without Docker's environment.*unknown flag.*401.*Open with sbx run/);
  assert.equal(envOutcome("b", x("before.core=none\nresult=no-core\nend=ok\n")).ok, true);
  assert.ok(!envOutcome("b", { code: 1, stdout: "", stderr: "x" }).ok);
  assert.ok(!envOutcome("b", null).ok);
  assert.ok(!envOutcome("b", x(side("before", "login") + "result=no-hc\nend=ok\n")).ok);
  assert.equal(describeDiff({ core: 1, missing: [], differs: [], extra: [] }), "matches");
});

test("probe comparison: missing vs different vs extra, native Codex as the baseline, Herdr Core reported", () => {
  assert.deepEqual(compareEnv({ HTTPS_PROXY: "aa", SSL_CERT_FILE: "bb", EXTRA_IGNORED: "x", CODEX_HOME: "cc" }, { HTTPS_PROXY: "aa", SSL_CERT_FILE: "zz", http_proxy: "dd" }),
    { missing: ["http_proxy"], differs: ["SSL_CERT_FILE"], extra: ["CODEX_HOME"], match: 1, specific: [] });
  const dockerEnv = { HTTPS_PROXY: "p1", https_proxy: "p1", HTTP_PROXY: "p1", http_proxy: "p1", SSL_CERT_FILE: "c1", CODEX_HOME: "h1", NODE_EXTRA_CA_CERTS: "n1" };
  const loginEnv = { NODE_EXTRA_CA_CERTS: "n1" }; // what a controlled check saw: only /etc/environment's value matched
  const probe = {
    complete: true, reference: dockerEnv, logs: {}, config: [],
    procs: {
      1700: { info: { comm: "herdr-core", args: "/home/agent/.local/bin/herdr-core serve", chain: "sh" }, env: loginEnv },
      1734: { info: { comm: "codex", args: "codex --no-daemon", chain: "bash<herdr-core<herdr-core" }, env: loginEnv, home: { path: "/home/agent/.codex", same: "yes", auth: "abc", config: "def" } },
      1900: { info: { comm: "codex", args: "codex", chain: "bash<tini" }, env: dockerEnv },
    },
  };
  const f = assessProbe(probe);
  const env1734 = f.find(x => x.key === "env-1734");
  assert.equal(env1734.level, "warn");
  assert.match(env1734.text, /started by Herdr Core\) vs the Codex Docker started \(process 1900\)/);
  assert.deepEqual(env1734.env.missing, ["CODEX_HOME", "HTTPS_PROXY", "HTTP_PROXY", "SSL_CERT_FILE", "http_proxy", "https_proxy"]);
  assert.equal(env1734.env.match, 1);
  assert.equal(f.find(x => x.key === "env-1900").level, "info");
  assert.equal(f.find(x => x.key === "core-1700").level, "warn");
  // After the fix: the core and a new Herdr Codex carry Docker's environment.
  probe.procs[1700].env = dockerEnv; probe.procs[1734].env = dockerEnv;
  const g = assessProbe(probe);
  assert.equal(g.filter(x => x.level === "warn").length, 0, JSON.stringify(g));
  assert.match(g.find(x => x.key === "core-1700").text, /uses Docker's environment \(7 variables match\)/);
  // A Codex reading another settings folder is reported.
  probe.procs[1734].home = { path: "/tmp/elsewhere", same: "no", auth: "absent", config: "absent" };
  assert.ok(assessProbe(probe).some(x => x.key === "home-1734" && x.level === "warn"));
});

// 0.3.0: a reported case (warning and repair offered after sign-in worked and 19 variables matched).
test("sign-in check verdict: healthy, process-specific CODEX_INTERNAL difference, stale agents, mismatched, unknown", async () => {
  const { summarizeProbe, PROCESS_SPECIFIC } = await import("../mods/docker-sbx/lib/authprobe.js");
  const docker = { HTTPS_PROXY: "p1", HTTP_PROXY: "p1", SSL_CERT_FILE: "c1", CODEX_HOME: "h1", NODE_EXTRA_CA_CERTS: "n1" };
  const remote = { ...docker, CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED: "x1" };
  const mk = (coreEnv, codexEnv, { coreAge = 100, codexAge = 50, native = true } = {}) => ({
    complete: true, reference: docker, logs: {}, config: [],
    procs: {
      1700: { info: { comm: "herdr-core", args: "herdr-core serve", chain: "sh", age_s: String(coreAge) }, env: coreEnv },
      1734: { info: { comm: "codex", args: "codex", chain: "bash<herdr-core<herdr-core", age_s: String(codexAge) }, env: codexEnv },
      ...(native ? { 1900: { info: { comm: "codex", args: "codex", chain: "bash<tini", age_s: "500" }, env: remote } } : {}),
    },
  });
  assert.ok(PROCESS_SPECIFIC.CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED);

  // Reported case: everything matches except Codex's per-process Remote Control switch.
  let p = mk(docker, docker), f = assessProbe(p), s = summarizeProbe(p, f);
  assert.equal(s.env, "healthy", JSON.stringify(f));
  assert.equal(s.fix, null, "no repair offered");
  assert.notEqual(s.level, "success", "never presented as sign-in success");
  assert.match(s.summary, /doesn't prove it/);
  assert.ok(f.some(x => x.key === "specific-1734" && /CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED/.test(x.text)));
  assert.ok(s.details.length >= 3, "full findings kept for Details / Copy");

  // Another, unclassified CODEX_INTERNAL_ name still counts.
  p = mk(docker, { ...docker, CODEX_INTERNAL_SOMETHING_ELSE: "z" }, { native: false });
  assert.equal(summarizeProbe(p, assessProbe(p)).env, "mismatched");

  // Core repaired, agent started before the repair: stale, no repair.
  p = mk(docker, { NODE_EXTRA_CA_CERTS: "n1" }, { coreAge: 30, codexAge: 400, native: false });
  f = assessProbe(p); s = summarizeProbe(p, f);
  assert.equal(s.env, "stale");
  assert.equal(s.fix, null);
  assert.match(f.find(x => x.key === "stale-1734").text, /No repair needed/);

  // Core without Docker's environment: mismatched, repair offered.
  p = mk({ NODE_EXTRA_CA_CERTS: "n1" }, { NODE_EXTRA_CA_CERTS: "n1" }, { native: false });
  s = summarizeProbe(p, assessProbe(p));
  assert.equal(s.env, "mismatched");
  assert.equal(s.fix, "prepare-env");

  // Same agent difference, but its Core is also wrong: not stale.
  p = mk({ NODE_EXTRA_CA_CERTS: "n1" }, { NODE_EXTRA_CA_CERTS: "n1" }, { coreAge: 30, codexAge: 400, native: false });
  assert.equal(summarizeProbe(p, assessProbe(p)).env, "mismatched");

  // Nothing to compare, or incomplete.
  p = { complete: true, reference: docker, logs: {}, config: [], procs: {} };
  assert.equal(summarizeProbe(p, assessProbe(p)).env, "unknown");
  p = { complete: false, procs: {}, logs: {}, config: [] };
  assert.equal(summarizeProbe(p, assessProbe(p)).env, "unknown");

  // Sign-in signals are separate from the environment and offer only the recovery restart.
  p = mk(docker, docker, { native: false });
  const prev = { ...p, time: "t0", "auth.fp": "a", logs: { "codex.log": { http401: "0" } } };
  p = { ...p, time: "t1", "auth.fp": "a", logs: { "codex.log": { http401: "3" } } };
  s = summarizeProbe(p, assessProbe(p, prev));
  assert.equal(s.env, "healthy");
  assert.equal(s.signals.length, 1);
  assert.equal(s.fix, "restart");
  assert.equal(s.level, "warning");
});
