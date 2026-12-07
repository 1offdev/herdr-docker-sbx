import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { detectCapabilities, helpCommands, helpFlags } from "../mods/docker-sbx/lib/caps.js";
import { assessSshConfig, parseSshConfig, sshArgs } from "../mods/docker-sbx/lib/ssh.js";
import {
  PLATFORMS, TIMEOUTS, executableName, isAbsolutePath, nodePlatform, parseMount, safeFolder, toolFolders, windowsReservedName,
} from "../mods/docker-sbx/lib/platform.js";

const read = f => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8");
const help055 = {
  sbx: read("sbx/0.55.0/sbx_help.txt"), sbxRun: read("sbx/0.55.0/sbx_run_help.txt"), sbxSetupSsh: read("sbx/0.55.0/sbx_setup_ssh_help.txt"),
  hcMachine: read("hc/0.1.23/machine_help.txt"), hcMachineAdd: read("hc/0.1.23/machine_add_help.txt"),
};

test("help parsing finds commands and flags (cobra and clap)", () => {
  const sbx = helpCommands(help055.sbx);
  for (const c of ["ls", "stop", "run", "exec", "setup", "diagnose", "daemon"]) assert.ok(sbx.has(c), c);
  assert.ok(!sbx.has("start"), "sbx 0.55 has no start command");
  const hc = helpCommands(help055.hcMachine);
  assert.deepEqual([...hc].sort(), ["add", "help", "login", "ls", "rename", "rm", "update"]);
  assert.ok(helpFlags(help055.sbxRun).has("--detach") && helpFlags(help055.sbxRun).has("--no-progress"));
});

test("capabilities of sbx 0.55.0 + hc 0.1.23, detected not assumed", () => {
  const { caps, flags, warnings } = detectCapabilities(help055, { sbx: "0.55.0", hc: "0.1.23" });
  for (const k of ["list", "stop", "start", "setupSsh", "diagnose", "register", "unregister", "installRemoteCore", "updateRemoteCore", "login"]) {
    assert.ok(caps[k].available, k);
  }
  assert.equal(caps.machineDisable.available, false);
  assert.match(caps.machineDisable.reason, /no machine disable/);
  assert.equal(flags.detachFlag, "--detach");
  assert.equal(flags.noProgress, true);
  assert.deepEqual(warnings, []);
});

test("capabilities degrade per feature with a reason", () => {
  const none = detectCapabilities({}, {});
  assert.equal(none.caps.list.available, false);
  assert.match(none.caps.list.reason, /sbx was not found/);
  assert.match(none.caps.register.reason, /Herdr Core \(hc\) was not found/);
  // An older run help with only --detached, and a future hc with disable.
  const older = detectCapabilities({ ...help055, sbxRun: "  -d, --detached   Run detached", hcMachine: help055.hcMachine.replace("  ls ", "  disable  Stop connecting\n  ls ") }, { sbx: "0.53.0", hc: "0.1.30" });
  assert.equal(older.flags.detachFlag, "--detached");
  assert.equal(older.flags.noProgress, false);
  assert.equal(older.caps.machineDisable.available, true);
  assert.deepEqual(older.warnings.map(w => w.code), ["sbx-too-old", "hc-untested"]);
  const noDetach = detectCapabilities({ ...help055, sbxRun: "Usage: sbx run" });
  assert.equal(noDetach.caps.start.available, false);
});

test("ssh -G preflight: Docker's endpoint detected, unsafe options flagged", () => {
  assert.deepEqual(sshArgs.config("demo1"), ["-G", "demo1.sbx"]);
  assert.throws(() => sshArgs.config("-oProxyCommand=x"));
  const ok = assessSshConfig(parseSshConfig(read("ssh/sbx-0.55.0-ssh-G-configured.txt")));
  assert.equal(ok.configured, true);
  assert.deepEqual(ok.warnings, []);
  assert.equal(assessSshConfig(parseSshConfig(read("ssh/not-configured-ssh-G.txt"))).configured, false);
  const win = assessSshConfig(parseSshConfig('proxycommand "C:\\Program Files\\Docker\\sbx.exe" ssh proxy \'%n\'\r\nforwardagent yes\r\ncontrolmaster auto\r\n'));
  assert.equal(win.configured, true);
  assert.deepEqual(win.warnings.map(w => w.code), ["ssh-forward-agent", "ssh-control-master"]);
  assert.equal(assessSshConfig(parseSshConfig("proxycommand /usr/bin/sbx ssh-connect demo %h %p")).configured, true);
  // First value wins, as in ssh.
  assert.equal(parseSshConfig("forwardagent no\nforwardagent yes").forwardagent, "no");
});

// Each platform branch, for all three OSes, from any OS.
const joinFor = p => (p === "win32" ? path.win32.join : path.posix.join);
const homes = { darwin: "/Users/me", linux: "/home/me", win32: "C:\\Users\\Me Ü" };

test("executables and tool folders on macOS, Linux and Windows", () => {
  assert.deepEqual(PLATFORMS, ["darwin", "linux", "win32"]);
  for (const p of PLATFORMS) {
    assert.equal(executableName("sbx", p), p === "win32" ? "sbx.exe" : "sbx");
    const dirs = toolFolders(p, p === "win32" ? { LOCALAPPDATA: "C:\\Users\\Me Ü\\AppData\\Local", SystemRoot: "C:\\Windows" } : {}, homes[p], joinFor(p));
    assert.ok(dirs.length >= 3, p);
    assert.ok(dirs.every(d => isAbsolutePath(d, p)), `${p}: ${dirs}`);
    if (p === "win32") {
      assert.ok(dirs.includes("C:\\Users\\Me Ü\\AppData\\Local\\DockerSandboxes\\bin"));
      assert.ok(dirs.includes("C:\\Windows\\System32\\OpenSSH"));
    }
    if (p === "darwin") assert.ok(dirs.includes("/opt/homebrew/bin"));
    if (p === "linux") assert.ok(!dirs.includes("/opt/homebrew/bin"));
  }
  assert.equal(executableName("sbx.EXE", "win32"), "sbx.EXE");
  assert.deepEqual(toolFolders("win32", {}, "C:\\Users\\x", path.win32.join)[0], "C:\\Users\\x\\AppData\\Local\\Programs\\herdr-app");
  assert.equal(nodePlatform("macos"), "darwin");
  assert.equal(nodePlatform("windows"), "win32");
  assert.equal(nodePlatform("plan9"), null);
});

test("mounts, folders and reserved names on every OS", () => {
  assert.deepEqual(parseMount("/home/me/p:/home/me/p"), { host: "/home/me/p", guest: "/home/me/p", readOnly: false });
  assert.deepEqual(parseMount("C:\\Users\\Me Ü\\proj:/c/Users/Me Ü/proj:ro"), { host: "C:\\Users\\Me Ü\\proj", guest: "/c/Users/Me Ü/proj", readOnly: true });
  assert.deepEqual(parseMount("/Users/me/My Project:/Users/me/My Project"), { host: "/Users/me/My Project", guest: "/Users/me/My Project", readOnly: false });
  assert.equal(parseMount("relative"), null);
  assert.equal(safeFolder("/w/x", "linux"), "/w/x");
  assert.equal(safeFolder("C:\\w", "win32"), "C:\\w");
  assert.equal(safeFolder("\\\\server\\share\\w", "win32"), "\\\\server\\share\\w");
  for (const bad of ["", "relative", "/w\nx", null]) assert.equal(safeFolder(bad, "linux"), null);
  assert.equal(safeFolder("/w", "win32"), null);
  assert.ok(windowsReservedName("CON") && windowsReservedName("com1.x") && !windowsReservedName("console"));
  assert.ok(Object.values(TIMEOUTS).every(t => t > 0 && t <= 600_000), "every timeout is bounded by Herdr's exec cap");
});
