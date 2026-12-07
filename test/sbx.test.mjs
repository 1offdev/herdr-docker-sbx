import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import {
  classifySbxError, normalizeStatus, parseDaemonStatus, parseDiagnose, parseList, parseVersion, sbxArgs, sshHost, validSandboxName,
} from "../mods/docker-sbx/lib/sbx.js";

const fx = v => new URL(`./fixtures/sbx/${v}/`, import.meta.url);
const read = (v, f) => readFileSync(new URL(f, fx(v)), "utf8");

test("sandbox names are validated before they reach any argv", () => {
  for (const ok of ["demo1", "my-sandbox", "a1", "codex.dev", "hds-test-1"]) assert.ok(validSandboxName(ok), ok);
  for (const bad of ["", "a", "-rf", "default", "Default", "has space", "x;rm", "../x", "a".repeat(64), "é-name", "a..b", "a.-b", null]) {
    assert.ok(!validSandboxName(bad), String(bad));
  }
  // Windows device names are reserved there (sbx run --help), fine elsewhere.
  assert.ok(!validSandboxName("con", "win32") && !validSandboxName("lpt1.x", "win32") && validSandboxName("con", "linux"));
  assert.throws(() => sbxArgs.stop("--all"), /valid sandbox name/);
  assert.equal(sshHost("demo1"), "demo1.sbx");
});

test("argv builders: --no-input everywhere, structured, no `sbx start`", () => {
  assert.deepEqual(sbxArgs.list(), ["--no-input", "ls", "--json"]);
  assert.deepEqual(sbxArgs.stop("demo1"), ["--no-input", "stop", "demo1"]);
  // sbx 0.54/0.55 have no start command: run --detach --name reuses the sandbox.
  assert.match(read("0.55.0", "sbx_start_help_unknown_command.txt"), /Usage:\n  sbx COMMAND/);
  assert.match(read("0.55.0", "sbx_stop_help.txt"), /can be restarted with "sbx run"/);
  assert.deepEqual(sbxArgs.start("demo1"), ["--no-input", "run", "--detach", "--name", "demo1"]);
  assert.deepEqual(sbxArgs.start("demo1", { detachFlag: "--detached", noProgress: true }), ["--no-input", "run", "--detached", "--no-progress", "--name", "demo1"]);
  assert.deepEqual(sbxArgs.setupSsh(), ["--no-input", "setup", "ssh"]);
  assert.deepEqual(sbxArgs.inspect("demo1"), ["--no-input", "inspect", "demo1", "--json"]);
  for (const f of Object.values(sbxArgs)) {
    let argv;
    try { argv = f("demo1"); } catch { continue; }
    assert.ok(argv.every(a => typeof a === "string" && !/[;&|`$]/.test(a)), String(argv));
  }
});

test("sbx ls output: bare arrays (0.54, 0.55) and wrapped lists (older)", () => {
  assert.deepEqual(parseList(read("0.54.1", "ls_json.json")), []);
  for (const [v, f] of [["0.54.1", "ls_json_stopped_2026-12-05.json"], ["0.55.0", "ls_json_stopped.json"]]) {
    const [s] = parseList(read(v, f));
    assert.equal(s.name, "example-box");
    assert.equal(s.status, "stopped");
    assert.equal(s.agent, "shell");
    assert.deepEqual(s.workspaces, ["/home/user/sbx-test"]);
    assert.deepEqual(s.mounts, ["/home/user/sbx-test:/home/user/sbx-test"]);
    assert.ok(s.lastUsedAt && s.id);
  }
  const rows = [{ name: "a1", status: "running", agent: "codex", workspaces: ["/w"] }, { name: "b2", status: "stopped (detached)" }];
  assert.deepEqual(parseList(JSON.stringify(rows)).map(r => [r.name, r.status]), [["a1", "running"], ["b2", "stopped"]]);
  assert.deepEqual(parseList({ sandboxes: rows }).map(r => r.name), ["a1", "b2"]);
  assert.deepEqual(parseList("   "), []);
  assert.deepEqual(parseList([{ status: "running" }, null, "x"]), []);
  for (const [raw, want] of [["running (not responding)", "unresponsive"], ["running (detached)", "running"], ["Starting", "starting"],
    ["stopping", "stopping"], ["exited", "stopped"], ["error: boom", "error"], ["mystery", "unknown"], [undefined, "unknown"]]) {
    assert.equal(normalizeStatus(raw), want, String(raw));
  }
});

test("version, daemon status and diagnose (0.55.0 captures)", () => {
  assert.deepEqual(parseVersion(read("0.55.0", "version_json.json")), { client: "0.55.0", server: "0.55.0", serverState: "running", apiVersion: parseVersion(read("0.55.0", "version_json.json")).apiVersion });
  assert.ok(parseVersion(read("0.55.0", "version_json.json")).apiVersion);
  assert.equal(parseVersion(read("0.54.1", "version_json.json")).client, "0.54.1");
  assert.equal(parseDaemonStatus(read("0.55.0", "daemon_status_json.json")).status, "running");
  const checks = parseDiagnose(read("0.55.0", "diagnose_json.json"));
  assert.ok(checks.length > 10);
  const virt = checks.find(c => c.id === "virtualization");
  assert.equal(virt.status, "fail");
  assert.match(virt.message, /no hypervisor/);
  assert.equal(checks.find(c => c.id === "authentication").status, "pass");
});

test("sbx errors map to actionable diagnostics", () => {
  for (const [stderr, code] of [
    ["warning: Docker Sandboxes has been updated and needs to restart; all running sandboxes will be stopped\nerror: ensure daemon: cannot prompt for restart: prompts are disabled by --no-input; run the command without it to confirm the restart\n  try: sbx daemon restart", "sbx-daemon-restart"],
    ["error: cannot connect to sandboxd: dial unix /x/sandboxd.sock: connect: connection refused", "sbx-daemon-down"],
    ["error: not signed in. Run sbx login", "sbx-login"],
    ["no hypervisor present: /dev/kvm does not exist", "sbx-virtualization"],
    ["error: sandbox \"x1\" does not exist", "sbx-missing-sandbox"],
    ["docker daemon failed to start inside the sandbox", "sbx-boot-timeout"],
    ["dial tcp [2600:1f18::1]:443: connect: network is unreachable", "sbx-network"],
    ["Error: unknown flag: --page-size", "sbx-unsupported"],
    ["error: failed to run sandbox container", "sbx-failed"],
  ]) assert.equal(classifySbxError(stderr), code, stderr);
});

test("every captured fixture is valid JSON without unsanitized personal paths", () => {
  for (const v of ["0.54.1", "0.55.0"]) {
    for (const f of readdirSync(fx(v))) {
      const text = read(v, f);
      // policy_ls_json.json is a real capture: sbx printed nothing (no rules yet).
      if (f.endsWith(".json") && text.length) JSON.parse(text);
      assert.ok(!/\/Users\/(?!user\b)[a-z]/i.test(text) && !/\/home\/(?!user\b|agent\b)[a-z]/i.test(text), `${v}/${f} contains a personal path`);
      assert.ok(!/\/tmp\/[^"\s]*\/s\/[0-9]+\/|scratchpad/.test(text), `${v}/${f} contains a scratch path`);
    }
  }
});
