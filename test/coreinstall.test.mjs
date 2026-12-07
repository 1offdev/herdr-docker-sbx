// Windows hosts install Herdr Core in the sandbox themselves, then register over SSH.
// The simulated Windows hc reproduces the observed failure (Windows 11 run):
// with no core in the sandbox, `hc machine add` (with or without --install) ends in
// "unreachable: no answer within 20 s"; with a core there it connects.
import assert from "node:assert/strict";
import test from "node:test";
import * as CI from "../mods/docker-sbx/lib/coreinstall.js";
import * as L from "../mods/docker-sbx/lib/lifecycle.js";
import { detectCapabilities } from "../mods/docker-sbx/lib/caps.js";

const SHA = "c2779a183d8dae5183e08a3492b7fcb24e95d5da26386428365a884a9c02066d";
const manifest = (v = "0.1.23", extra = {}) => JSON.stringify({
  version: v, generation: 1,
  targets: {
    "linux-x86_64": { url: `https://releases.herdr.dev/core/${v}/herdr-core-linux-x86_64.tar.gz`, sha256: SHA },
    "linux-aarch64": { url: `https://releases.herdr.dev/core/${v}/herdr-core-linux-aarch64.tar.gz`, sha256: "7ea2d4a3ed1d5b8b93331f72666aabf6e219dc73c1791a84ab4ff4a6ef93483d" },
    ...extra,
  },
});

test("only Windows hosts install Herdr Core themselves", () => {
  assert.equal(CI.needsHostInstall("win32"), true);
  assert.equal(CI.needsHostInstall("darwin"), false);
  assert.equal(CI.needsHostInstall("linux"), false);
  assert.equal(CI.needsHostInstall(undefined), false);
});

test("probe: architecture and core version; what to do", () => {
  assert.deepEqual(CI.parseProbe("arch=x86_64\ncore=none\n"), { arch: "x86_64", target: "linux-x86_64", version: null });
  assert.deepEqual(CI.parseProbe("arch=aarch64\r\ncore=hc 0.1.23\r\n"), { arch: "aarch64", target: "linux-aarch64", version: "0.1.23" });
  assert.equal(CI.parseProbe("arch=riscv64\ncore=none").target, null);
  assert.equal(CI.parseProbe("arch=x86_64\ncore=garbage").version, "unknown");
  assert.equal(CI.coreAction(CI.parseProbe("arch=x86_64\ncore=none"), "hc 0.1.23"), "install");
  assert.equal(CI.coreAction(CI.parseProbe("arch=x86_64\ncore=hc 0.1.20"), "hc 0.1.23"), "update");
  assert.equal(CI.coreAction(CI.parseProbe("arch=x86_64\ncore=garbage"), "hc 0.1.23"), "update");
  assert.equal(CI.coreAction(CI.parseProbe("arch=x86_64\ncore=hc 0.1.23"), "hc 0.1.23"), "none");
  assert.equal(CI.coreAction(CI.parseProbe("arch=x86_64\ncore=hc 0.1.24"), "hc 0.1.23"), "none");
  // The probe never writes to stderr and has the same lookup as Herdr Core's.
  assert.match(CI.PROBE_SCRIPT, /command -v herdr-core/);
  assert.match(CI.PROBE_SCRIPT, /\.local\/bin\/herdr-core/);
  assert.deepEqual(CI.probeArgv("box").slice(0, 4), ["exec", "box", "sh", "-c"]);
  assert.throws(() => CI.probeArgv("-x"));
});

test("release: only Herdr's exact URL for that version and target, with a SHA-256", () => {
  assert.equal(CI.manifestUrl("hc 0.1.23"), "https://releases.herdr.dev/core/0.1.23/manifest.json");
  assert.throws(() => CI.manifestUrl("latest"));
  assert.deepEqual(CI.pickRelease(manifest(), "0.1.23", "linux-x86_64"),
    { url: "https://releases.herdr.dev/core/0.1.23/herdr-core-linux-x86_64.tar.gz", sha256: SHA, file: "herdr-core-0.1.23-linux-x86_64.tar.gz" });
  assert.match(CI.pickRelease(manifest("0.1.22"), "0.1.23", "linux-x86_64").error, /no Herdr Core 0\.1\.23/);
  assert.match(CI.pickRelease("<html>", "0.1.23", "linux-x86_64").error, /isn't valid JSON/);
  assert.match(CI.pickRelease(manifest(), "0.1.23", "linux-riscv64").error, /no Herdr Core 0\.1\.23 for linux-riscv64/);
  // A redirected or foreign URL, or a bad checksum, is refused.
  const evil = JSON.stringify({ version: "0.1.23", targets: { "linux-x86_64": { url: "https://evil.example/herdr-core-linux-x86_64.tar.gz", sha256: SHA } } });
  assert.ok(CI.pickRelease(evil, "0.1.23", "linux-x86_64").error);
  const nosum = JSON.stringify({ version: "0.1.23", targets: { "linux-x86_64": { url: "https://releases.herdr.dev/core/0.1.23/herdr-core-linux-x86_64.tar.gz", sha256: "abc" } } });
  assert.match(CI.pickRelease(nosum, "0.1.23", "linux-x86_64").error, /checksum/);
});

test("argv: https only, bounded, values as arguments (never in the script), cleanup scoped", () => {
  const d = CI.downloadArgv("https://releases.herdr.dev/core/0.1.23/manifest.json", "C:\\x\\m.json");
  assert.deepEqual(d.slice(0, 4), ["-fsSL", "--proto", "=https", "--retry"]);
  assert.ok(d.includes("--max-time"));
  assert.throws(() => CI.downloadArgv("https://evil.example/x", "f"));
  const dest = CI.sandboxTemp("abc123def");
  assert.equal(dest, "/tmp/hds-core-abc123def.tar.gz");
  assert.throws(() => CI.sandboxTemp("../x"));
  assert.deepEqual(CI.copyArgv("C:\\a b\\f.tar.gz", "box", dest), ["cp", "C:\\a b\\f.tar.gz", `box:${dest}`]);
  const i = CI.installArgv("box", SHA, dest);
  assert.deepEqual([i[0], i[1], i[2], i[3], i[5], i[6], i[7]], ["exec", "box", "sh", "-c", "hds-core", SHA, dest]);
  assert.ok(!i[4].includes(SHA), "the checksum is an argument, not script text");
  assert.match(i[4], /sha256sum "\$src"/);
  assert.ok(i[4].indexOf("sha256sum") < i[4].indexOf("tar -xzf"), "verified before extracting");
  assert.throws(() => CI.installArgv("box", "nothex", dest));
  assert.throws(() => CI.installArgv("box", SHA, "/home/agent/x"));
  assert.deepEqual(CI.cleanupArgv("box", dest), ["exec", "-u", "root", "box", "rm", "-f", "--", dest]);
  assert.throws(() => CI.cleanupArgv("box", "/"));
  assert.equal(CI.hostCachePath("C:/Users/u/.config/herdr-app/", "f.tar.gz", "win32"), "C:\\Users\\u\\.config\\herdr-app\\data\\docker-sbx\\core\\f.tar.gz");
  assert.equal(CI.hostCachePath("/home/u/.config/herdr-app", "f.tar.gz", "linux"), "/home/u/.config/herdr-app/data/docker-sbx/core/f.tar.gz");
});

// ---- the register flow on a simulated Windows host -------------------------------------------

function winWorld(opts = {}) {
  const w = {
    core: opts.core ?? null, // version in the sandbox, or null
    arch: opts.arch ?? "x86_64",
    files: new Map(), sandboxFiles: new Map(), calls: [], prompts: [], answers: [...(opts.answers ?? [])],
    machines: [], progress: [],
  };
  const log = (t, a) => w.calls.push(`${t} ${a[0] === "exec" && a[2] === "sh" ? `exec ${a[1]} sh -c <${a.includes("hds-core") ? "install" : "probe"}>` : a.join(" ")}`);
  w.deps = {
    platform: opts.platform ?? "win32",
    appHome: "C:\\Users\\u\\.config\\herdr-app",
    nonce: () => "n0nce1",
    readFile: async p => w.files.get(p) ?? null,
    curl: async argv => {
      log("curl", argv);
      if (opts.offline) return { code: 6, stdout: "", stderr: "curl: (6) Could not resolve host: releases.herdr.dev" };
      const url = argv[argv.length - 1], out = argv[argv.indexOf("-o") + 1];
      w.files.set(out, url.endsWith("manifest.json") ? (opts.manifest ?? manifest()) : "TARBALL");
      return { code: 0, stdout: "", stderr: "" };
    },
    sbx: async argv => {
      log("sbx", argv);
      const a = argv.filter(x => x !== "--no-input");
      if (a[0] === "ls") return { code: 0, stdout: JSON.stringify([{ name: "box", status: "running", agent: "codex", workspaces: ["C:\\w"] }]), stderr: "" };
      if (a[0] === "exec" && a.includes("hds-env")) {
        const side = p => `${p}.core=20\n${p}.match=9\n${p}.missing=\n${p}.differs=\n${p}.extra=\n${p}.other=\n${p}.state=docker\n`;
        return { code: 0, stdout: `hds_env=1\nmode=refresh\nuser=agent\n${side("before")}result=ok\nend=ok\n`, stderr: "" };
      }
      if (a[0] === "exec" && a[2] === "sh") {
        if (!a.includes("hds-core")) return { code: 0, stdout: `arch=${w.arch}\ncore=${w.core ? `hc ${w.core}` : "none"}\n`, stderr: "" };
        const [sha, dest] = a.slice(-2);
        if (!w.sandboxFiles.has(dest)) return { code: 2, stdout: "", stderr: "sha256sum: no such file" };
        if (opts.damaged || !/^[0-9a-f]{64}$/.test(sha)) return { code: 3, stdout: "", stderr: "checksum mismatch" };
        w.core = "0.1.23";
        return { code: 0, stdout: "hc 0.1.23\n", stderr: "" };
      }
      if (a[0] === "exec" && a[1] === "-u") { w.sandboxFiles.delete(a[a.length - 1]); return { code: 0, stdout: "", stderr: "" }; }
      if (a[0] === "cp") {
        if (!w.files.has(a[1])) return { code: 1, stdout: "", stderr: "no such file" };
        w.sandboxFiles.set(a[2].split(":").slice(1).join(":"), w.files.get(a[1]));
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "unknown" };
    },
    hc: async argv => {
      log("hc", argv);
      if (argv[1] === "ls") return { code: 0, stdout: JSON.stringify({ machines: w.machines }), stderr: "" };
      if (argv[1] === "add") {
        // As observed on Windows: no core there → the probe hangs until Core's 20 s limit.
        if (!w.core) return { code: 1, stdout: "", stderr: JSON.stringify({ error: { kind: "unreachable", message: "cannot reach box.sbx: no answer within 20 s", hint: "" } }) };
        w.machines.push({ name: "box", target: "box.sbx", via: false, state: "connected", version: w.core, id: "i", host: "box" });
        return { code: 0, stdout: "{}", stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "?" };
    },
    ssh: async argv => ({ code: 0, stdout: `hostname ${argv[1]}\nproxycommand "C:\\\\sbx.exe" ssh proxy %n\nforwardagent no\n`, stderr: "" }),
    sleep: async () => {}, now: () => 0,
    progress: t => w.progress.push(t),
    confirm: async p => { w.prompts.push(p); return w.answers.length ? w.answers.shift() : true; },
    store: { get: () => null, set: () => {}, remove: () => {} },
    note: () => {},
    caps: detectCapabilities({ sbx: "Sandbox Commands:\n  ls    l\n  exec  e\n  cp  c\n", hcMachine: "Commands:\n  add  a\n  ls  l\n", hcMachineAdd: "--install" }).caps,
    flags: {}, localHc: "0.1.23",
  };
  return w;
}

test("Windows: no core → one confirmation, host download, verified install, then standard SSH add", async () => {
  const w = winWorld();
  const r = await L.register(w.deps, "box");
  assert.ok(r.ok, r.text);
  assert.match(r.text, /Added box to Herdr as "box" \(connected, Herdr Core 0\.1\.23\)/);
  assert.deepEqual(w.prompts.map(p => p.title), ["Install Herdr Core in box?"]);
  assert.match(w.prompts[0].detail, /releases\.herdr\.dev/);
  assert.match(w.prompts[0].detail, /SHA-256/);
  const order = ["sbx exec box sh -c <probe>", "curl ", "sbx cp ", "sbx exec box sh -c <install>", "sbx exec -u root box rm -f -- /tmp/hds-core-n0nce1.tar.gz", "hc machine add --json --name box box.sbx"];
  const at = order.map(s => w.calls.findIndex(c => c.startsWith(s)));
  assert.ok(at.every(i => i >= 0), JSON.stringify(w.calls));
  assert.deepEqual([...at].sort((a, b) => a - b), at, "in order");
  assert.ok(w.calls.some(c => c.includes("https://releases.herdr.dev/core/0.1.23/manifest.json")));
  assert.ok(w.calls.some(c => c.includes("https://releases.herdr.dev/core/0.1.23/herdr-core-linux-x86_64.tar.gz")));
  assert.ok(!w.calls.some(c => c.includes("--install")), "Herdr's own --install is not used on Windows");
  assert.ok(!w.calls.some(c => c.includes("--via")), "registration stays standard SSH");
  assert.equal(w.sandboxFiles.size, 0, "the copied archive is removed");
});

test("Windows: a sandbox that already has the core is added with no download and no prompt", async () => {
  const w = winWorld({ core: "0.1.23" });
  const r = await L.register(w.deps, "box");
  assert.ok(r.ok, r.text);
  assert.equal(w.prompts.length, 0);
  assert.ok(!w.calls.some(c => c.startsWith("curl") || c.startsWith("sbx cp")));
});

test("Windows: an older core is updated after confirmation; arm64 sandboxes get the aarch64 build", async () => {
  const w = winWorld({ core: "0.1.20", arch: "aarch64" });
  const r = await L.register(w.deps, "box");
  assert.ok(r.ok, r.text);
  assert.equal(w.prompts[0].title, "Update Herdr Core in box?");
  assert.ok(w.calls.some(c => c.includes("herdr-core-linux-aarch64.tar.gz")));
});

test("Windows: declining, offline, a damaged download and an unknown processor change nothing and say why", async () => {
  let w = winWorld({ answers: [false] });
  let r = await L.register(w.deps, "box");
  assert.equal(r.cancelled, true);
  assert.match(r.text, /Nothing was installed/);
  assert.ok(!w.calls.some(c => c.startsWith("curl") || c.startsWith("hc machine add")));

  w = winWorld({ offline: true });
  r = await L.register(w.deps, "box");
  assert.equal(r.ok, false);
  assert.equal(r.diagnostic.code, "remote-install-failed");
  assert.match(r.text, /Couldn't reach releases\.herdr\.dev/);
  assert.ok(!w.calls.some(c => c.startsWith("hc machine add")));

  w = winWorld({ damaged: true });
  r = await L.register(w.deps, "box");
  assert.equal(r.ok, false);
  assert.match(r.text, /damaged/);
  assert.equal(w.core, null);
  assert.equal(w.sandboxFiles.size, 0, "cleanup runs after a failed install too");

  w = winWorld({ manifest: JSON.stringify({ version: "0.1.23", targets: { "linux-x86_64": { url: "https://evil.example/x.tar.gz", sha256: SHA } } }) });
  r = await L.register(w.deps, "box");
  assert.equal(r.ok, false);
  assert.ok(!w.calls.some(c => c.startsWith("sbx cp")), "nothing from elsewhere is copied in");

  w = winWorld({ arch: "riscv64" });
  r = await L.register(w.deps, "box");
  assert.equal(r.ok, false);
  assert.match(r.diagnostic.detail, /no Herdr Core build for this sandbox's processor \(riscv64\)/);
});

test("Windows: the Install and add… fix (assumeInstall) doesn't ask twice and never uses --install", async () => {
  const w = winWorld();
  const r = await L.register(w.deps, "box", { assumeInstall: true });
  assert.ok(r.ok, r.text);
  assert.equal(w.prompts.length, 0);
  assert.ok(!w.calls.some(c => c.includes("--install")));
});

test("macOS and Linux keep Herdr's own path: no probe, no download", async () => {
  for (const platform of ["darwin", "linux"]) {
    const w = winWorld({ platform, core: "0.1.23" });
    const r = await L.register(w.deps, "box");
    assert.ok(r.ok, r.text);
    assert.ok(!w.calls.some(c => c.includes("<probe>") || c.startsWith("curl")), platform);
  }
});

test("Windows: restoring a registration after Start checks the core first (none missing: no prompt)", async () => {
  for (const core of ["0.1.23", null]) {
    const w = winWorld({ core });
    w.deps.store = { get: () => ({ machine: { name: "box", target: "box.sbx", via: false, session: null } }), set: () => {}, remove: () => {} };
    w.deps.sbx = (orig => async argv => {
      const a = argv.filter(x => x !== "--no-input");
      if (a[0] === "run") return { code: 0, stdout: "", stderr: "" };
      return orig(argv);
    })(w.deps.sbx);
    const r = await L.start(w.deps, "box");
    assert.ok(r.ok, `${core}: ${r.text}`);
    assert.equal(w.prompts.length, core ? 0 : 1, `core ${core}`);
    assert.ok(w.calls.some(c => c.includes("<probe>")));
    assert.ok(w.calls.some(c => c.startsWith("hc machine add --json --name box box.sbx")));
  }
});
