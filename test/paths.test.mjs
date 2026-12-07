// Workspace protection and host paths: every OS's rules run on every OS.
import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  checkAll, checkPath, containedCandidates, DEFAULT_GUARD, expandHome, HELPER_PS1, mkdirArgv, normalize, parseResolve, requiredVolume,
  resolveArgv, suggestWorkspace, worst,
} from "../mods/docker-sbx/lib/paths.js";
import { normalizeSettings, weakenedGuard } from "../mods/docker-sbx/lib/settings.js";

const mac = { platform: "darwin", home: "/Users/ann" };
const lin = { platform: "linux", home: "/home/ann" };
const win = { platform: "win32", home: "C:\\Users\\Ann" };
const w = (p, o) => worst(checkPath(p, o));

test("normalisation: separators, dots, verbatim prefixes, drive letters, UNC", () => {
  assert.equal(normalize("/a//b/./c/../d/", "unix"), "/a/b/d");
  assert.equal(normalize("/../..", "unix"), "/");
  assert.equal(normalize("c:\\Users\\Ann\\..\\Bob", "windows"), "C:/Users/Bob");
  assert.equal(normalize("\\\\?\\C:\\Work", "windows"), "C:/Work");
  assert.equal(normalize("\\\\?\\UNC\\srv\\share\\x", "windows"), "//srv/share/x");
  assert.equal(expandHome("~/p", "/home/ann"), "/home/ann/p");
  assert.equal(expandHome("~\\p", "C:\\Users\\Ann"), "C:\\Users\\Ann\\p");
});

test("roots, home, parents and system folders are blocked on macOS, Linux and Windows", () => {
  for (const [p, o] of [["/", mac], ["/Users", mac], ["/Users/ann", mac], ["~", mac], ["/System/Library", mac], ["/etc", lin], ["/home", lin], ["/home/ann/", lin],
    ["C:\\", win], ["D:\\", win], ["c:\\users", win], ["C:\\Users\\Ann", win], ["C:\\Windows\\System32", win], ["C:\\Program Files\\x", win]]) {
    assert.equal(w(p, o), "block", `${o.platform} ${p}`);
  }
  for (const [p, o] of [["/Users/ann/dev/app", mac], ["/home/ann/src/app", lin], ["C:\\Users\\Ann\\dev\\app", win], ["D:\\Projects\\app", win], ["/srv/work", lin]]) {
    assert.equal(w(p, o), "allow", `${o.platform} ${p}`);
  }
});

test("credentials and private app data are blocked, inside and containing", () => {
  for (const p of ["~/.ssh", "~/.aws/config", "~/.codex", "~/.claude", "~/.config/herdr-app", "~/Library/Keychains", "~/Library/Application Support/x"]) assert.equal(w(p, mac), "block", p);
  assert.equal(w("~/.local/state/sandboxes", lin), "block");
  assert.equal(w("C:\\Users\\Ann\\AppData\\Roaming", win), "block");
  // A folder containing credentials is only flagged when they exist there (resolver's answer).
  const dev = "/home/ann/dev";
  assert.equal(worst(checkPath(dev, { ...lin, existing: [] })), "allow");
  // Containment by the home folder itself is "is", handled above; a parent of .ssh that isn't home:
  const c = containedCandidates("/home/ann/.config", lin);
  assert.ok(c.includes("/home/ann/.config/herdr-app") && c.includes("/home/ann/.config/gh"));
  assert.equal(worst(checkPath("/home/ann/.config", { ...lin, existing: ["/home/ann/.config/gh"] })), "block");
  assert.equal(worst(checkPath("/home/ann/.config", { ...lin, existing: [] })), "allow");
});

test("case: macOS and Windows compare case-insensitively, Linux doesn't", () => {
  assert.equal(w("/users/ANN/.SSH", mac), "block");
  assert.equal(w("c:\\USERS\\ann\\appdata", win), "block");
  assert.equal(w("/home/ann/.SSH", lin), "allow");
});

test("symlinks and junctions: the resolved target decides", () => {
  assert.equal(worst(checkPath("/home/ann/link", { ...lin, resolved: "/home/ann/.ssh" })), "block");
  assert.equal(worst(checkPath("D:\\work\\j", { ...win, resolved: "\\\\?\\C:\\Windows" })), "block");
  const f = checkPath("/home/ann/link", { ...lin, resolved: "/etc" });
  assert.match(f[0].message, /\/etc is a system folder/);
});

test("external drives and network shares: volume roots warn, folders on them are fine", () => {
  assert.equal(w("/Volumes/USB", mac), "warn");
  assert.equal(w("/Volumes/USB/project", mac), "allow");
  assert.equal(w("/media/ann/Disk", lin), "warn");
  assert.equal(w("\\\\nas\\share", win), "warn");
  assert.equal(w("\\\\nas\\share\\proj", win), "allow");
  assert.equal(w("E:\\proj with space\\Ünïcødé", win), "allow");
  assert.equal(requiredVolume("/Volumes/USB/p", "darwin"), "/Volumes/USB");
  assert.equal(requiredVolume("E:\\p", "win32"), "E:/");
  assert.equal(requiredVolume("C:\\p", "win32"), null);
  assert.equal(requiredVolume("/home/ann/p", "linux"), null);
});

test("relative paths are never accepted; overrides need acknowledgement and permission", () => {
  assert.equal(w("project", lin), "block");
  const opts = { ...lin, guard: DEFAULT_GUARD };
  assert.equal(checkAll(["/home/ann/src/x"], opts).needs, "none");
  assert.equal(checkAll(["/media/ann/Disk"], opts).needs, "confirm");
  assert.equal(checkAll(["/media/ann/Disk"], opts, ["/media/ann/Disk"]).needs, "none");
  assert.deepEqual(checkAll(["/media/ann/Disk"], opts, ["/media/ann/Disk"]).overridden, ["/media/ann/Disk"]);
  assert.equal(checkAll(["/home/ann"], opts, ["/home/ann"]).needs, "blocked");
  const lax = { ...lin, guard: { ...DEFAULT_GUARD, allowBlockOverride: true } };
  assert.equal(checkAll(["/home/ann"], lax).needs, "confirm");
  assert.equal(checkAll(["/home/ann"], lax, ["/home/ann"]).needs, "none");
  assert.equal(checkAll(["rel"], lax, ["rel"]).needs, "blocked");
  // Off means off (the person's choice, shown as weakened in Settings).
  assert.equal(checkAll(["/"], { ...lin, guard: { ...DEFAULT_GUARD, enabled: false } }).needs, "none");
});

test("folders the person protects; settings validation; weakened guard is reported", () => {
  const guard = { ...DEFAULT_GUARD, userPaths: [{ path: "~/clients", action: "block" }, { path: "/srv/shared", action: "warn" }] };
  assert.equal(w("/home/ann/clients/acme", { ...lin, guard }), "block");
  assert.equal(w("/home/ann", { ...lin, guard }), "block");
  assert.equal(w("/srv/shared", { ...lin, guard }), "warn");
  assert.equal(w("/srv", { ...lin, guard }), "warn"); // contains a protected folder
  const s = normalizeSettings({ guard: { roots: "nope", home: "warn", userPaths: [{ path: "x\u0000" }, { path: " /a ", action: "zz" }] }, monitorSeconds: 1, defaultWorkspace: 3 });
  assert.equal(s.guard.roots, "block");
  assert.deepEqual(s.guard.userPaths, [{ path: "/a", action: "block" }]);
  assert.equal(s.monitorSeconds, 10);
  assert.equal(s.defaultWorkspace, "");
  assert.equal(s.showShortcut, true);
  assert.deepEqual(weakenedGuard(s.guard), ["home → warn"]);
  assert.deepEqual(weakenedGuard(normalizeSettings(null).guard), []);
});

test("default workspace suggestions on each OS", () => {
  assert.equal(suggestWorkspace("~/Developer", "app", mac), "/Users/ann/Developer/app");
  assert.equal(suggestWorkspace("D:\\Work\\", "app", win), "D:\\Work\\app");
  assert.equal(suggestWorkspace("~/Developer", "../x", mac), null);
  assert.equal(suggestWorkspace("rel", "app", lin), null);
});

test("resolver and mkdir argv: fixed scripts, the path is an argument, never code", () => {
  const u = resolveArgv("/tmp/a b; rm -rf ~", ["/x"], { platform: "linux" });
  assert.equal(u.command, "/bin/sh");
  assert.equal(u.args[0], "-c");
  assert.equal(u.args[2], "hds-resolve");
  assert.deepEqual(u.args.slice(3), ["/tmp/a b; rm -rf ~", "/x"]);
  const m = resolveArgv("C:\\a'b\";$(x)", [], { platform: "win32", ps1Path: "C:\\h\\hds-helper.ps1" });
  assert.ok(m.args.includes("-File") && m.args.includes("-NoProfile"));
  assert.ok(!m.args.includes("-Command"), "never -Command with a path");
  assert.equal(m.args[m.args.length - 1], "C:\\a'b\";$(x)");
  assert.deepEqual(mkdirArgv("/tmp/-x", { platform: "darwin" }), { command: "mkdir", args: ["-p", "--", "/tmp/-x"] });
  assert.ok(mkdirArgv("D:\\New", { platform: "win32", ps1Path: "C:\\h.ps1" }).args.includes("mkdir"));
  assert.match(HELPER_PS1, /param\(\[string\]\$Mode, \[string\]\$P\)/);
  // 0.3.1 (found on Windows): the helper prints UTF-8, before any output, and is itself ASCII
  // (PowerShell 5.1 reads a .ps1 without a BOM in the ANSI code page).
  assert.match(HELPER_PS1, /\[Console\]::OutputEncoding = New-Object System\.Text\.UTF8Encoding \$false/);
  assert.ok(HELPER_PS1.indexOf("OutputEncoding") < HELPER_PS1.indexOf("'error=relative'"));
  assert.ok(/^[\x00-\x7f]*$/.test(HELPER_PS1), "HELPER_PS1 must stay ASCII");
});

const run = promisify(execFile);
test("RESOLVE_SH resolves symlinks for real and reports existing protected folders", { skip: process.platform === "win32" }, async () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "hds paths ")));
  try {
    mkdirSync(join(d, "real dir"));
    mkdirSync(join(d, "real dir", ".ssh"));
    symlinkSync(join(d, "real dir"), join(d, "link"));
    writeFileSync(join(d, "file"), "x");
    const exec = async (p, c = []) => { const a = resolveArgv(p, c, { platform: "linux" }); return parseResolve((await run(a.command, a.args)).stdout); };
    const r = await exec(join(d, "link"), [join(d, "real dir", ".ssh"), join(d, "real dir", ".aws")]);
    assert.equal(r.resolved, join(d, "real dir"));
    assert.equal(r.exists, true);
    assert.equal(r.dir, true);
    assert.deepEqual(r.has, [join(d, "real dir", ".ssh")]);
    assert.equal(r.complete, true);
    const missing = await exec(join(d, "link", "new", "deeper"));
    assert.equal(missing.exists, false);
    assert.equal(missing.resolved, join(d, "real dir", "new", "deeper"));
    assert.equal((await exec(join(d, "file"))).dir, false);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// Close the panel after a successful launch only.
import { LAUNCH_KINDS, shouldClosePanel } from "../mods/docker-sbx/lib/settings.js";
test("close after launch is on by default and only after a clean launch", () => {
  const s = normalizeSettings(null);
  assert.equal(s.closeAfterLaunch, true);
  assert.equal(normalizeSettings({ closeAfterLaunch: false }).closeAfterLaunch, false);
  for (const k of ["agent", "resume", "new-agent", "shell", "docker-agent"]) assert.ok(LAUNCH_KINDS.includes(k));
  const ok = { ok: true, launched: true, level: "success" };
  assert.equal(shouldClosePanel("agent", ok, s), true);
  assert.equal(shouldClosePanel("agent", { ...ok, level: "info" }, s), true, "focused an existing session");
  assert.equal(shouldClosePanel("agent", { ...ok, level: "warning" }, s), false, "environment check failed: keep it readable");
  assert.equal(shouldClosePanel("agent", { ok: false, level: "error" }, s), false);
  assert.equal(shouldClosePanel("agent-flow", { ok: true, level: "success" }, s), false, "registered but nothing launched");
  assert.equal(shouldClosePanel("agent", { ...ok, followUp: { action: "login" } }, s), false, "needs input");
  assert.equal(shouldClosePanel("stop", ok, s), false);
  assert.equal(shouldClosePanel("agent", ok, { ...s, closeAfterLaunch: false }), false);
});
