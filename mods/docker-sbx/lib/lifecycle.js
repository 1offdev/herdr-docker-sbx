// Coordinated lifecycle operations. Pure with respect to Herdr: every side
// effect goes through `deps`, so the same code runs in the mod (deps from
// "herdr") and in Node tests (fakes).
//
// Reconnection control: Herdr Core 0.1.23
// has no machine disable, and redials a machine it can't reach about every
// 30 s. A coordinated stop therefore forgets the machine first (`hc machine
// rm`, verified to stop the redials), then stops the sandbox, verifies the
// state and watches for an unintended restart. Start re-adds exactly what was
// removed (same name and target), which brings back the same machine identity
// and the spaces stored in the sandbox's own core.
//
// deps: {
//   sbx(argv, timeoutMs) → Promise<{code, stdout, stderr}> (rejects if sbx can't start)
//   hc(argv, timeoutMs)  → Promise<{code, stdout, stderr}> (rejects on spawn failure or timeout)
//   ssh(argv, timeoutMs) → Promise<{code, stdout, stderr}>
//   sleep(ms), now(), progress(text)
//   confirm({title, detail, confirmLabel, danger}) → Promise<boolean>
//   store: {get(name), set(name, record), remove(name)}   (records of machines the mod removed)
//   note(sandbox, action)                                   (for external-change detection)
//   recordEnv?(sandbox, outcome)                           (environment checks, for the report)
//   caps: detectCapabilities().caps, flags: detectCapabilities().flags, localHc: "0.1.23"
//   platform?: "win32" | "darwin" | "linux"                (host; win32 installs Herdr Core itself)
//   curl?(argv, timeoutMs), readFile?(path) → Promise<string|null>, appHome?: string, nonce?() → string
// }
// Every operation resolves to {ok, level, text, diagnostic?, followUp?}; it never throws for
// expected failures.

import { classifyMachineAddError, classifySpawnError, diagnostic } from "./diagnose.js";
import { compareVersions, hcArgs, machineForSandbox, machineNameFor, parseHcError, parseMachines, sandboxOfTarget } from "./hc.js";
import { TIMEOUTS } from "./platform.js";
import { cleanForDisplay } from "./redact.js";
import { envArgv, envOutcome } from "./sandboxenv.js";
import { classifySbxError, parseList, sbxArgs } from "./sbx.js";
import { createArgv, createEnv, removeArgv, templateSaveArgv } from "./create.js";
import * as CI from "./coreinstall.js";
import { createCredentialWarning } from "./credentials.js";
import { assessSshConfig, parseSshConfig, sshArgs } from "./ssh.js";

const POLL_MS = 2_000;
const WATCH_POLL_MS = 5_000;

const ok = (text, extra = {}) => ({ ok: true, level: "success", text, ...extra });
const info = (text, extra = {}) => ({ ok: true, level: "info", text, ...extra });
const cancelled = text => ({ ok: false, level: "info", text: text ?? "Cancelled. Nothing was changed.", cancelled: true });
const fail = (code, extra = {}) => {
  const d = diagnostic(code, extra);
  return { ok: false, level: "error", text: d.title, diagnostic: d };
};

async function call(deps, tool, argv, timeout, env = null) {
  try {
    const r = await (env && Object.keys(env).length ? deps[tool](argv, timeout, env) : deps[tool](argv, timeout));
    return { ...r, code: r?.code ?? 1, stdout: r?.stdout ?? "", stderr: r?.stderr ?? "" };
  } catch (error) {
    return { code: -1, stdout: "", stderr: String(error?.message ?? error), spawnError: classifySpawnError(tool, error) };
  }
}

const detailOf = r => cleanForDisplay(r.stderr || r.stdout, 300);

async function listSandboxes(deps) {
  const r = await call(deps, "sbx", sbxArgs.list(), TIMEOUTS.list);
  if (r.spawnError) return { error: fail(r.spawnError) };
  if (r.code !== 0) return { error: fail(classifySbxError(r.stderr), { detail: detailOf(r) }) };
  try { return { sandboxes: parseList(r.stdout) }; } catch { return { error: fail("sbx-unsupported", { detail: "sbx ls printed something other than JSON." }) }; }
}

async function sandboxState(deps, name) {
  const l = await listSandboxes(deps);
  if (l.error) return l;
  return { sandbox: l.sandboxes.find(s => s.name === name) ?? null };
}

async function listMachines(deps) {
  const r = await call(deps, "hc", hcArgs.machines(), TIMEOUTS.list);
  if (r.spawnError) return { error: fail(r.spawnError) };
  if (r.code !== 0) return { error: fail("hc-failed", { detail: cleanForDisplay(parseHcError(r.stderr, r.stdout)?.message ?? "", 300) }) };
  try { return { machines: parseMachines(r.stdout) }; } catch { return { error: fail("hc-failed", { detail: "hc machine ls printed something other than JSON." }) }; }
}

/** Polls until `test(state)` holds or the timeout passes. Returns the last observation. */
async function waitFor(deps, read, test, timeout, interval = POLL_MS) {
  const end = deps.now() + timeout;
  let last = await read();
  while (!last.error && !test(last) && deps.now() < end) {
    await deps.sleep(interval);
    last = await read();
  }
  return last;
}

const isRunning = s => s && (s.status === "running" || s.status === "unresponsive");

// ---- building blocks ------------------------------------------------------

async function startSandbox(deps, name) {
  deps.progress(`Starting ${name}…`);
  deps.note(name, "start");
  const r = await call(deps, "sbx", sbxArgs.start(name, deps.flags), TIMEOUTS.start);
  if (r.spawnError) return fail(r.spawnError);
  if (r.code !== 0) return fail(classifySbxError(r.stderr), { detail: detailOf(r) });
  deps.progress(`Verifying that ${name} is running…`);
  const seen = await waitFor(deps, () => sandboxState(deps, name), s => isRunning(s.sandbox), TIMEOUTS.verifyState);
  if (seen.error) return seen.error;
  if (!isRunning(seen.sandbox)) {
    return fail("sbx-failed", { title: `${name} didn't reach the running state`, detail: `sbx reported success, but sbx ls shows "${seen.sandbox?.statusText ?? "missing"}".` });
  }
  return ok(`${name} is running.`);
}

async function waitConnected(deps, machine) {
  deps.progress(`Waiting for Herdr to connect to ${machine}…`);
  const seen = await waitFor(deps, () => listMachines(deps),
    l => ["connected", "needs_login"].includes(l.machines.find(m => m.name === machine)?.state), TIMEOUTS.connect);
  if (seen.error) return { error: seen.error };
  return { machine: seen.machines.find(m => m.name === machine) ?? null };
}

function connectionResult(deps, name, m, verb) {
  if (!m) return fail("machine-unreachable", { title: `Herdr lost the machine "${name}"`, detail: "It's no longer in hc machine ls." });
  if (m.state === "needs_login") return { ...fail("machine-needs-login"), followUp: { action: "login", machine: m.name } };
  if (m.state !== "connected") {
    return fail("machine-unreachable", { detail: m.why ? cleanForDisplay(m.why, 200) : `State after ${Math.round(TIMEOUTS.connect / 1000)} s: ${m.state}.` });
  }
  if (deps.localHc && m.version && compareVersions(m.version, deps.localHc) === -1) {
    return { ok: true, level: "warning", text: `${verb} "${m.name}". Its Herdr Core ${m.version} is older than this computer's ${deps.localHc}.`, diagnostic: diagnostic("remote-core-incompatible", { title: "The sandbox's Herdr Core is older" }) };
  }
  return ok(`${verb} "${m.name}" (connected${m.version ? `, Herdr Core ${m.version}` : ""}).`);
}

/**
 * Make the sandbox's Herdr Core give new terminals Docker's current environment
 * (proxy, certificates, CODEX_HOME…). One `sbx exec` that compares, and restarts the core with
 * `hc server restart --fresh` only when they differ. Running sandboxes only: exec starts a stopped one.
 * Returns envOutcome(): { ok, changed, level, text, detail }.
 */
export async function prepareEnv(deps, name) {
  deps.progress(`Checking that Herdr in ${name} uses Docker's environment…`);
  const r = await call(deps, "sbx", envArgv(name, "refresh"), TIMEOUTS.info);
  const out = envOutcome(name, r.spawnError ? null : r);
  deps.recordEnv?.(name, out);
  return out;
}

// A connected result, after making new Herdr terminals in the sandbox use Docker's environment.
async function connected(deps, name, m, verb) {
  const r = connectionResult(deps, name, m, verb);
  if (!r.ok || m?.state !== "connected") return r;
  const e = await prepareEnv(deps, name);
  if (!e.text) return r;
  return { ...r, level: e.ok ? r.level : "warning", text: `${r.text} ${e.text}` };
}

async function ensureSsh(deps, name) {
  deps.progress("Checking the *.sbx SSH endpoint…");
  const r = await call(deps, "ssh", sshArgs.config(name), TIMEOUTS.info);
  if (r.spawnError) return fail("ssh-missing");
  let a = r.code === 0 ? assessSshConfig(parseSshConfig(r.stdout)) : { configured: false, warnings: [] };
  if (!a.configured) {
    if (deps.caps?.setupSsh?.available === false) return fail("ssh-not-configured", { detail: deps.caps.setupSsh.reason, fix: undefined });
    const yes = await deps.confirm({
      title: "Set up SSH access to sandboxes?",
      detail: "Herdr connects to sandboxes through Docker's *.sbx SSH endpoint, which isn't set up on this computer. Docker Sandboxes will write a generated SSH config and add one Include line to ~/.ssh/config (`sbx setup ssh`). It doesn't change your other SSH hosts, and `sbx setup ssh remove` undoes it.",
      confirmLabel: "Set up SSH",
    });
    if (!yes) return cancelled("SSH wasn't set up, so the sandbox wasn't added. Nothing was changed.");
    deps.progress("Running sbx setup ssh…");
    const s = await call(deps, "sbx", sbxArgs.setupSsh(), TIMEOUTS.setupSsh);
    if (s.spawnError) return fail(s.spawnError);
    if (s.code !== 0) return fail(classifySbxError(s.stderr) === "sbx-failed" ? "ssh-not-configured" : classifySbxError(s.stderr), { detail: detailOf(s) });
    const again = await call(deps, "ssh", sshArgs.config(name), TIMEOUTS.info);
    a = again.code === 0 ? assessSshConfig(parseSshConfig(again.stdout)) : { configured: false, warnings: [] };
    if (!a.configured) return fail("ssh-not-configured", { detail: "sbx setup ssh finished, but ssh still doesn't route *.sbx through Docker Sandboxes. Check ~/.ssh/config for an earlier Host or Match block that matches *.sbx." });
  }
  if (a.warnings.length) {
    const yes = await deps.confirm({
      title: "Continue with this SSH setting?",
      detail: a.warnings.map(w => w.text).join("\n\n") + "\n\nThe sandbox is untrusted. Continue only if you meant to allow this.",
      confirmLabel: "Continue anyway",
      danger: true,
    });
    if (!yes) return cancelled("Not added. Fix the SSH setting, then try again.");
  }
  return null;
}

async function addMachine(deps, name, { install, machine }) {
  deps.progress(install ? `Adding ${name} to Herdr and installing Herdr Core there…` : `Adding ${name} to Herdr…`);
  const r = await call(deps, "hc", hcArgs.add(name, { install, machine }), TIMEOUTS.machineAdd);
  if (r.spawnError === "hc-not-found") return { error: fail("hc-not-found") };
  if (r.spawnError) return { error: fail("ssh-timeout", { detail: `No answer within ${Math.round(TIMEOUTS.machineAdd / 1000)} s.` }) };
  if (r.code === 0) return { added: true };
  const err = parseHcError(r.stderr, r.stdout);
  return { code: classifyMachineAddError(err), message: cleanForDisplay(err?.message ?? "", 300) };
}

// On a Windows host, put the official Linux Herdr Core in the sandbox before `hc machine add`
// (Core's own first-time probe hangs there). Returns null when the sandbox is ready, or a result.
async function hostInstallCore(deps, name, { assumeInstall = false } = {}) {
  deps.progress(`Checking Herdr Core in ${name}…`);
  const p = await call(deps, "sbx", CI.probeArgv(name), TIMEOUTS.info);
  if (p.spawnError) return fail(p.spawnError);
  if (p.code !== 0) return fail("remote-install-failed", { title: `Couldn't check Herdr Core in ${name}`, detail: detailOf(p) });
  const probe = CI.parseProbe(p.stdout);
  const action = CI.coreAction(probe, deps.localHc);
  if (action === "none") return null;
  const version = CI.plainVersion(deps.localHc);
  if (!version) return fail("remote-install-failed", { detail: "This computer's Herdr Core version is unknown, so the matching build can't be chosen." });
  if (!probe.target) return fail("remote-install-failed", { detail: `Herdr publishes no Herdr Core build for this sandbox's processor (${cleanForDisplay(probe.arch ?? "unknown", 40)}).` });
  if (!assumeInstall) {
    const yes = await deps.confirm({
      title: `${action === "install" ? "Install" : "Update"} Herdr Core in ${name}?`,
      detail: `${action === "install" ? "The sandbox has no Herdr Core." : `The sandbox's Herdr Core ${probe.version} is older than this computer's ${version}.`} This computer downloads the official Herdr Core ${version} for Linux (${probe.target}) from releases.herdr.dev, copies it into the sandbox, checks its SHA-256 there and installs it as ~/.local/bin/herdr-core. The sandbox needs no network access for this, and nothing else is installed.\n\nOn Windows the mod does this itself because Herdr Core's own install can't start from Windows yet.`,
      confirmLabel: action === "install" ? "Install and add" : "Update and add",
    });
    if (!yes) return cancelled(`${name} wasn't added. Nothing was installed.`);
  }
  deps.progress(`Downloading the release list for Herdr Core ${version}…`);
  const mPath = CI.hostCachePath(deps.appHome, `manifest-${version}.json`, deps.platform);
  const m = await call(deps, "curl", CI.downloadArgv(CI.manifestUrl(version), mPath), TIMEOUTS.download);
  if (m.spawnError || m.code !== 0) return fail("remote-install-failed", { title: "Couldn't reach releases.herdr.dev", detail: m.spawnError ? "curl.exe isn't available on this computer." : detailOf(m) });
  let text = null;
  try { text = await deps.readFile(mPath); } catch { text = null; }
  const rel = CI.pickRelease(text, version, probe.target);
  if (rel.error) return fail("remote-install-failed", { detail: rel.error });
  deps.progress(`Downloading Herdr Core ${version} for ${probe.target}…`);
  const file = CI.hostCachePath(deps.appHome, rel.file, deps.platform);
  const d = await call(deps, "curl", CI.downloadArgv(rel.url, file), TIMEOUTS.download);
  if (d.spawnError || d.code !== 0) return fail("remote-install-failed", { title: "Downloading Herdr Core failed", detail: detailOf(d) });
  const dest = CI.sandboxTemp(deps.nonce?.() ?? Math.random().toString(36).slice(2, 12).padEnd(6, "0"));
  deps.progress(`Copying Herdr Core into ${name}…`);
  const c = await call(deps, "sbx", CI.copyArgv(file, name, dest), TIMEOUTS.info);
  if (c.spawnError || c.code !== 0) return fail("remote-install-failed", { title: `Copying Herdr Core into ${name} failed`, detail: detailOf(c) });
  deps.progress(`Checking and installing Herdr Core in ${name}…`);
  const i = await call(deps, "sbx", CI.installArgv(name, rel.sha256, dest), TIMEOUTS.info);
  await call(deps, "sbx", CI.cleanupArgv(name, dest), TIMEOUTS.info);
  if (i.spawnError || i.code !== 0) {
    const bad = /checksum mismatch/.test(i.stderr);
    return fail("remote-install-failed", { title: bad ? "The Herdr Core download is damaged" : `Installing Herdr Core in ${name} failed`, detail: bad ? "Its SHA-256 didn't match releases.herdr.dev's. Nothing was installed. Retry." : detailOf(i) });
  }
  deps.progress(`Herdr Core ${CI.plainVersion(i.stdout) ?? version} is installed in ${name}.`);
  return null;
}

async function forgetMachine(deps, machine) {
  deps.progress(`Removing "${machine}" from Herdr…`);
  const r = await call(deps, "hc", hcArgs.remove(machine), TIMEOUTS.machineRm);
  if (r.spawnError) return fail(r.spawnError);
  if (r.code !== 0) return fail("hc-failed", { detail: cleanForDisplay(parseHcError(r.stderr, r.stdout)?.message ?? "", 300) });
  const after = await listMachines(deps);
  if (after.error) return after.error;
  if (after.machines.some(m => m.name === machine)) return fail("hc-failed", { detail: `"${machine}" is still listed by hc machine ls.` });
  return null;
}

async function readdMachine(deps, record) {
  deps.progress(`Adding "${record.name}" back to Herdr…`);
  let argv;
  try { argv = hcArgs.readd(record); } catch { return fail("hc-failed", { detail: "The saved registration is invalid." }); }
  const r = await call(deps, "hc", argv, TIMEOUTS.machineAdd);
  if (r.spawnError === "hc-not-found") return fail("hc-not-found");
  if (r.spawnError) return fail("ssh-timeout");
  if (r.code !== 0) {
    const err = parseHcError(r.stderr, r.stdout);
    const code = classifyMachineAddError(err);
    if (code !== "already-added") return fail(code, { detail: cleanForDisplay(err?.message ?? "", 300) });
  }
  return null;
}

function sessionWarning(sessions) {
  if (!sessions) return "";
  const parts = [];
  if (sessions.working) parts.push(`${sessions.working} agent${sessions.working > 1 ? "s are" : " is"} working`);
  if (sessions.blocked) parts.push(`${sessions.blocked} agent${sessions.blocked > 1 ? "s are" : " is"} waiting for you`);
  const idle = (sessions.agents ?? 0) - (sessions.working ?? 0) - (sessions.blocked ?? 0);
  if (idle > 0) parts.push(`${idle} other agent${idle > 1 ? "s" : ""}`);
  const plain = (sessions.terminals ?? 0) - (sessions.agents ?? 0);
  if (plain > 0) parts.push(`${plain} terminal${plain > 1 ? "s" : ""}`);
  return parts.length ? `Running in it now: ${parts.join(", ")}. Their programs end when the sandbox stops.` : "";
}

const RESTORE_NOTE = "Herdr keeps a sandbox's spaces and tabs in the sandbox's own Herdr Core, so they come back when it's added again with the same name; programs that were running come back as fresh shells.";

// ---- operations -------------------------------------------------------------

export async function register(deps, name, { assumeInstall = false } = {}) {
  deps.progress(`Checking ${name}…`);
  const st = await sandboxState(deps, name);
  if (st.error) return st.error;
  if (!st.sandbox) return fail("sbx-missing-sandbox");
  const ml = await listMachines(deps);
  if (ml.error) return ml.error;
  const found = machineForSandbox(ml.machines, name);
  if (found?.match === "name-other-target") return fail("name-conflict");
  if (found?.match === "via-sbx-exec") return info(`${name} is already in Herdr as "${found.machine.name}" through sbx exec. Use Repair to switch it to the standard SSH registration.`);
  if (found?.match === "ssh-target" && found.machine.state === "connected") {
    deps.store.remove(name);
    const r = await connected(deps, name, found.machine, `${name} is already in Herdr as`);
    return r.ok && r.level === "success" ? { ...r, level: "info" } : r;
  }

  const sshProblem = await ensureSsh(deps, name);
  if (sshProblem) return sshProblem;

  if (!isRunning(st.sandbox)) {
    if (st.sandbox.status !== "stopped") return fail("sbx-failed", { title: `${name} is ${st.sandbox.statusText || st.sandbox.status}`, detail: "Wait until it has started or stopped, then try again." });
    const yes = await deps.confirm({ title: `Start ${name}?`, detail: `${name} is stopped. Herdr can only add a running sandbox, so it must be started first.`, confirmLabel: "Start and add" });
    if (!yes) return cancelled(`${name} wasn't started or added.`);
    const s = await startSandbox(deps, name);
    if (!s.ok) return s;
  }

  if (found?.match === "ssh-target") {
    const w = await waitConnected(deps, found.machine.name);
    if (w.error) return w.error;
    deps.store.remove(name);
    return connected(deps, name, w.machine, `${name} is in Herdr as`);
  }

  if (CI.needsHostInstall(deps.platform)) {
    const pre = await hostInstallCore(deps, name, { assumeInstall });
    if (pre) return pre;
  }
  // Herdr's machine-name rules are stricter than Docker's sandbox names (capitals, length): lib/hc.js.
  const machine = machineNameFor(name, ml.machines.filter(m => sandboxOfTarget(m.target) !== name).map(m => m.name));
  let added = await addMachine(deps, name, { machine, install: !CI.needsHostInstall(deps.platform) && assumeInstall && deps.caps?.installRemoteCore?.available !== false });
  if (added.error) return added.error;
  if (added.code === "remote-core-missing" || (added.code === "remote-core-incompatible" && !assumeInstall)) {
    if (CI.needsHostInstall(deps.platform)) return fail(added.code, { detail: added.message });
    if (deps.caps?.installRemoteCore?.available === false) return fail(added.code, { detail: deps.caps.installRemoteCore.reason });
    const yes = await deps.confirm({
      title: `Install Herdr Core in ${name}?`,
      detail: `${added.code === "remote-core-missing" ? "The sandbox has no Herdr Core." : "The sandbox's Herdr Core is too old."} Herdr will copy Herdr Core ${deps.localHc ?? ""} into the sandbox (\`hc machine add --install\`); for a different operating system it downloads the matching official build. Nothing else is installed.`,
      confirmLabel: "Install and add",
    });
    if (!yes) return cancelled(`${name} wasn't added. Nothing was installed.`);
    added = await addMachine(deps, name, { install: true, machine });
    if (added.error) return added.error;
  }
  if (!added.added && added.code !== "already-added") return fail(added.code, { detail: added.message });
  deps.store.remove(name);
  const w = await waitConnected(deps, machine);
  if (w.error) return w.error;
  return connected(deps, name, w.machine, `Added ${name} to Herdr as`);
}

/** opts: {sessions, skipConfirm, watch=true}. sessions: row.sessions (live Herdr data). */
export async function stop(deps, name, { sessions = null, skipConfirm = false, watch = true } = {}) {
  deps.progress(`Checking ${name}…`);
  const st = await sandboxState(deps, name);
  if (st.error) return st.error;
  if (!st.sandbox) return fail("sbx-missing-sandbox");
  if (st.sandbox.status === "stopped") return info(`${name} is already stopped.`);
  const ml = await listMachines(deps);
  if (ml.error) return ml.error;
  const found = machineForSandbox(ml.machines, name);
  const ours = found && found.match !== "name-other-target" ? found.machine : null;

  // Always asked: an agent started outside Herdr (`sbx run` in another terminal) is invisible here.
  if (!skipConfirm) {
    const lines = [];
    const sw = sessionWarning(sessions);
    lines.push(sw || "Everything running in the sandbox stops, including an agent started outside Herdr.");
    if (ours) {
      lines.push(`Herdr would reconnect to "${ours.name}" and could start the sandbox again, so this panel removes it from Herdr first and adds it back when you start the sandbox here. ${RESTORE_NOTE}`);
    }
    lines.push("Files in the workspace and agent conversation histories stay in the sandbox.");
    const yes = await deps.confirm({ title: `Stop ${name}?`, detail: lines.join("\n\n"), confirmLabel: sessions?.working ? "Stop anyway" : "Stop", danger: !!sessions?.working });
    if (!yes) return cancelled();
  }

  if (ours) {
    const record = { machine: { name: ours.name, target: ours.target, via: ours.via, session: ours.session }, removedAt: deps.now(), stoppedAt: null };
    deps.store.set(name, record);
    const f = await forgetMachine(deps, ours.name);
    if (f) {
      deps.store.remove(name);
      return { ...f, text: `${f.text}. ${name} was not stopped.` };
    }
  }

  deps.progress(`Stopping ${name}…`);
  deps.note(name, "stop");
  const r = await call(deps, "sbx", sbxArgs.stop(name), TIMEOUTS.stop);
  if (r.spawnError || r.code !== 0) {
    const failure = r.spawnError ? fail(r.spawnError) : fail(classifySbxError(r.stderr), { detail: detailOf(r) });
    // Roll back: the sandbox keeps running, so put its Herdr registration back.
    const record = deps.store.get(name);
    if (ours && record?.machine) {
      const back = await readdMachine(deps, record.machine);
      if (!back) deps.store.remove(name);
      return { ...failure, text: `${failure.text}. ${back ? `"${ours.name}" could not be added back to Herdr; use Add to Herdr.` : `"${ours.name}" was added back to Herdr.`}` };
    }
    return failure;
  }

  deps.progress(`Verifying that ${name} stopped…`);
  const seen = await waitFor(deps, () => sandboxState(deps, name), s => s.sandbox?.status === "stopped", TIMEOUTS.verifyState);
  if (seen.error) return seen.error;
  if (seen.sandbox?.status !== "stopped") {
    return fail("sbx-failed", { title: `${name} didn't reach the stopped state`, detail: `sbx stop exited successfully, but sbx ls shows "${seen.sandbox?.statusText ?? "missing"}".` });
  }
  const stoppedAt = deps.now();
  const rec = deps.store.get(name);
  if (rec) deps.store.set(name, { ...rec, stoppedAt });

  if (watch) {
    const end = stoppedAt + TIMEOUTS.watch;
    while (deps.now() < end) {
      deps.progress(`Stopped. Watching for an unintended restart (${Math.max(0, Math.ceil((end - deps.now()) / 1000))} s)…`);
      await deps.sleep(WATCH_POLL_MS);
      const w = await sandboxState(deps, name);
      if (w.error) break;
      if (isRunning(w.sandbox)) {
        return {
          ok: false, level: "warning", restartedAfterStop: true,
          text: `${name} was stopped successfully but started again ${Math.round((deps.now() - stoppedAt) / 1000)} s later, outside this panel. A program that keeps a connection to the sandbox (for example an SSH client's reconnect or another desktop app) may have reconnected. It was not stopped again.`,
        };
      }
    }
  }
  return ok(ours
    ? `Stopped ${name}${watch ? `; it stayed stopped for ${Math.round(TIMEOUTS.watch / 1000)} s` : ""}. "${ours.name}" will be added back to Herdr when you start it here.`
    : `Stopped ${name}${watch ? `; it stayed stopped for ${Math.round(TIMEOUTS.watch / 1000)} s` : ""}.`);
}

export async function start(deps, name) {
  deps.progress(`Checking ${name}…`);
  const st = await sandboxState(deps, name);
  if (st.error) return st.error;
  // `sbx run --name` creates a sandbox when the name is unknown: never call it then.
  if (!st.sandbox) return fail("sbx-missing-sandbox");
  if (!isRunning(st.sandbox)) {
    if (st.sandbox.status !== "stopped") return fail("sbx-failed", { title: `${name} is ${st.sandbox.statusText || st.sandbox.status}`, detail: "Wait until it has stopped, then start it." });
    const s = await startSandbox(deps, name);
    if (!s.ok) return s;
  }
  return restoreConnection(deps, name);
}

async function restoreConnection(deps, name) {
  const ml = await listMachines(deps);
  if (ml.error) return ml.error;
  const found = machineForSandbox(ml.machines, name);
  const record = deps.store.get(name);
  if (found && found.match !== "name-other-target") {
    deps.store.remove(name);
    const w = await waitConnected(deps, found.machine.name);
    if (w.error) return w.error;
    return connected(deps, name, w.machine, `${name} is running and in Herdr as`);
  }
  if (!record?.machine) return info(`${name} is running. It isn't in Herdr; use Add to Herdr to connect it.`);
  const clash = ml.machines.find(m => m.name === record.machine.name);
  if (clash) {
    return fail("name-conflict", { title: `${name} is running, but "${record.machine.name}" now names another machine`, detail: "Its registration wasn't restored. Rename or remove that machine in Settings → Machines, then use Add to Herdr." });
  }
  // A sandbox whose Herdr Core is gone (rebuilt, say) would hang Core's re-add on Windows.
  if (CI.needsHostInstall(deps.platform) && !record.machine.via) {
    const pre = await hostInstallCore(deps, name);
    if (pre) return pre.cancelled ? pre : { ...pre, text: `${name} is running, but Herdr couldn't add "${record.machine.name}" back: ${pre.text}` };
  }
  const back = await readdMachine(deps, record.machine);
  if (back) return { ...back, text: `${name} is running, but Herdr couldn't add "${record.machine.name}" back: ${back.text}` };
  deps.store.remove(name);
  const w = await waitConnected(deps, record.machine.name);
  if (w.error) return w.error;
  return connected(deps, name, w.machine, `${name} is running and back in Herdr as`);
}

export async function restart(deps, name, { sessions = null } = {}) {
  const st = await sandboxState(deps, name);
  if (st.error) return st.error;
  if (!st.sandbox) return fail("sbx-missing-sandbox");
  const yes = await deps.confirm({
    title: `Restart ${name}?`,
    detail: [sessionWarning(sessions), `The sandbox stops and starts again. Its Herdr registration is removed during the restart and added back afterwards. ${RESTORE_NOTE}`].filter(Boolean).join("\n\n"),
    confirmLabel: sessions?.working ? "Restart anyway" : "Restart",
    danger: !!sessions?.working,
  });
  if (!yes) return cancelled();
  const s = await stop(deps, name, { sessions, skipConfirm: true, watch: false });
  if (!s.ok) return s;
  return start(deps, name);
}

export async function unregister(deps, name, { skipConfirm = false } = {}) {
  const ml = await listMachines(deps);
  if (ml.error) return ml.error;
  const found = machineForSandbox(ml.machines, name);
  const record = deps.store.get(name);
  if (!found || found.match === "name-other-target") {
    if (record) {
      const yes = skipConfirm || await deps.confirm({ title: `Don't add ${name} back to Herdr?`, detail: `"${record.machine.name}" was removed from Herdr when this panel stopped the sandbox, and would be added back on start. This forgets that.`, confirmLabel: "Forget" });
      if (!yes) return cancelled();
      deps.store.remove(name);
      return ok(`${name} won't be added back to Herdr on start.`);
    }
    return info(`${name} isn't in Herdr.`);
  }
  const yes = skipConfirm || await deps.confirm({
    title: `Remove "${found.machine.name}" from Herdr?`,
    detail: `Herdr forgets this machine and stops connecting to it. Terminals that are running in the sandbox keep running there until it stops. ${RESTORE_NOTE} The sandbox, its workspace and agent histories aren't changed.`,
    confirmLabel: "Remove",
    danger: true,
  });
  if (!yes) return cancelled();
  const f = await forgetMachine(deps, found.machine.name);
  if (f) return f;
  deps.store.remove(name);
  return ok(`Removed "${found.machine.name}" from Herdr.`);
}

export async function updateCore(deps, name) {
  const ml = await listMachines(deps);
  if (ml.error) return ml.error;
  const found = machineForSandbox(ml.machines, name);
  if (!found || found.match === "name-other-target") return info(`${name} isn't in Herdr.`);
  const st = await sandboxState(deps, name);
  if (st.error) return st.error;
  if (!isRunning(st.sandbox)) return info(`Start ${name} first.`);
  const yes = await deps.confirm({
    title: `Update Herdr Core in ${name}?`,
    detail: `Herdr copies this computer's Herdr Core ${deps.localHc ?? ""} into the sandbox and restarts the core there (\`hc machine update\`). Its terminals keep running.`,
    confirmLabel: "Update",
  });
  if (!yes) return cancelled();
  deps.progress(`Updating Herdr Core in ${name}…`);
  const r = await call(deps, "hc", hcArgs.update(found.machine.name), TIMEOUTS.machineUpdate);
  if (r.spawnError) return fail(r.spawnError === "hc-not-found" ? "hc-not-found" : "ssh-timeout");
  if (r.code !== 0) return fail("remote-install-failed", { detail: cleanForDisplay(parseHcError(r.stderr, r.stdout)?.message ?? "", 300) });
  const w = await waitConnected(deps, found.machine.name);
  if (w.error) return w.error;
  return connected(deps, name, w.machine, "Updated");
}

/** Repair: pick the fix for what's wrong now. */
export async function repair(deps, name) {
  deps.progress(`Checking ${name}…`);
  const st = await sandboxState(deps, name);
  if (st.error) return st.error;
  if (!st.sandbox) return fail("sbx-missing-sandbox");
  const ml = await listMachines(deps);
  if (ml.error) return ml.error;
  const found = machineForSandbox(ml.machines, name);
  if (!found) return register(deps, name);
  if (found.match === "name-other-target") return fail("name-conflict");
  const m = found.machine;

  if (found.match === "via-sbx-exec") {
    const yes = await deps.confirm({
      title: `Switch "${m.name}" to the standard SSH registration?`,
      detail: `Herdr reaches this sandbox through "sbx exec" (--via). sbx starts a stopped sandbox for every exec, so Herdr's reconnect wakes it. Herdr will forget "${m.name}" and add the sandbox again through Docker's *.sbx SSH endpoint under the name "${name}".${isRunning(st.sandbox) ? "" : ` ${name} is stopped; it is started first.`} ${RESTORE_NOTE}`,
      confirmLabel: "Switch",
    });
    if (!yes) return cancelled();
    if (!isRunning(st.sandbox)) {
      const s = await startSandbox(deps, name);
      if (!s.ok) return s;
    }
    const sshProblem = await ensureSsh(deps, name);
    if (sshProblem) return sshProblem;
    deps.store.set(name, { machine: { name: m.name, target: m.target, via: m.via, session: m.session }, removedAt: deps.now(), stoppedAt: null });
    const f = await forgetMachine(deps, m.name);
    if (f) { deps.store.remove(name); return f; }
    const r = await register(deps, name);
    if (r.ok) deps.store.remove(name);
    else r.text = `${r.text}. The previous registration is saved; Start or Add to Herdr restores a registration.`;
    return r;
  }

  if (!isRunning(st.sandbox)) return info(`${name} is stopped. Start it to reconnect.`);
  if (m.state === "needs_login") return { ...fail("machine-needs-login"), followUp: { action: "login", machine: m.name } };
  if (m.state === "connected") {
    if (deps.localHc && m.version && compareVersions(m.version, deps.localHc) === -1) return updateCore(deps, name);
    const e = await prepareEnv(deps, name);
    if (!e.ok) return { ok: false, level: "warning", text: e.text };
    return e.changed ? ok(e.text) : info(`"${m.name}" is connected and uses Docker's environment. Nothing to repair.`);
  }
  const sshProblem = await ensureSsh(deps, name);
  if (sshProblem) return sshProblem;
  const w = await waitConnected(deps, m.name);
  if (w.error) return w.error;
  if (w.machine?.state === "connected") return connected(deps, name, w.machine, "Reconnected");
  const yes = await deps.confirm({
    title: `Add "${m.name}" again?`,
    detail: `Herdr still can't reach it${w.machine?.why ? ` (${cleanForDisplay(w.machine.why, 160)})` : ""}. Herdr will forget the machine and add it again with the same name and target. ${RESTORE_NOTE}`,
    confirmLabel: "Add again",
  });
  if (!yes) return cancelled();
  deps.store.set(name, { machine: { name: m.name, target: m.target, via: m.via, session: m.session }, removedAt: deps.now(), stoppedAt: null });
  const f = await forgetMachine(deps, m.name);
  if (f) { deps.store.remove(name); return f; }
  return restoreConnection(deps, name);
}

/** Set up the *.sbx endpoint on its own (diagnostics). `ssh -G` needs a host: any valid name. */
export async function setupSshEndpoint(deps) {
  const p = await ensureSsh(deps, "sbx-check");
  return p ?? ok("The *.sbx SSH endpoint is set up.");
}

export async function forgetStale(deps, machine) {
  const yes = await deps.confirm({
    title: `Remove "${machine}" from Herdr?`,
    detail: "Its sandbox no longer exists, but Herdr keeps trying to connect to it. Only this registration is removed.",
    confirmLabel: "Remove",
    danger: true,
  });
  if (!yes) return cancelled();
  const f = await forgetMachine(deps, machine);
  return f ?? ok(`Removed "${machine}" from Herdr.`);
}

// ---- create and delete (0.3.0) -------------------------------------------------------------

/**
 * Create a sandbox from a validated request (create.js validateCreate().normalized). The panel has
 * already shown the summary and checked the workspace folders. Doesn't start, register or launch
 * anything else: the result offers those as next steps.
 * opts.afterCreate: [{argv, text}] (duplicate: sandbox-scoped allow rules); opts.snapshot: {source, tag}.
 */
export async function create(deps, n, { afterCreate = [], snapshot = null } = {}) {
  const l = await listSandboxes(deps);
  if (l.error) return l.error;
  if (l.sandboxes.some(s => s.name === n.name)) return fail("sbx-failed", { title: `A sandbox named ${n.name} already exists`, detail: "Choose another name." });
  if (snapshot) {
    // Docker saves a template only from a stopped sandbox (sbx 0.55 asks "must be stopped before
    // saving. Stop it now?"). The panel stops it first with the coordinated stop; never here.
    const src = l.sandboxes.find(s => s.name === snapshot.source);
    if (!src) return fail("sbx-missing-sandbox");
    if (src.status !== "stopped") return fail("sbx-failed", { title: `${snapshot.source} is ${src.statusText || src.status}`, detail: "Docker can only snapshot a stopped sandbox. Stop it first, or duplicate without the filesystem." });
    deps.progress(`Saving a snapshot of ${snapshot.source} as ${snapshot.tag}…`);
    const t = await call(deps, "sbx", templateSaveArgv(snapshot.source, snapshot.tag), TIMEOUTS.start);
    if (t.spawnError) return fail(t.spawnError);
    if (t.code !== 0) return fail(classifySbxError(t.stderr), { title: `Couldn't snapshot ${snapshot.source}`, detail: detailOf(t) });
  }
  deps.progress(`Creating ${n.name} (sbx create; the first sandbox for an agent downloads its image)…`);
  deps.note(n.name, "create");
  const r = await call(deps, "sbx", createArgv(n), TIMEOUTS.start, createEnv(n));
  if (r.spawnError) return fail(r.spawnError);
  if (r.code !== 0) return fail(classifySbxError(r.stderr), { title: `sbx couldn't create ${n.name}`, detail: detailOf(r) });
  deps.progress(`Verifying that ${n.name} exists…`);
  const seen = await waitFor(deps, () => sandboxState(deps, n.name), s => !!s.sandbox, TIMEOUTS.list * 2);
  if (seen.error) return seen.error;
  if (!seen.sandbox) return fail("sbx-failed", { title: `${n.name} doesn't appear in sbx ls`, detail: "sbx create exited successfully, but the sandbox isn't listed." });
  const notes = [];
  for (const step of afterCreate) {
    deps.progress(`${step.text}…`);
    const x = await call(deps, "sbx", step.argv, TIMEOUTS.info);
    notes.push(x.code === 0 ? `${step.text}: done.` : `${step.text}: failed (${detailOf(x) || `exit ${x.code}`}).`);
  }
  const failedSteps = notes.filter(t => /failed/.test(t)).length;
  // sbx's own warning when the agent has no credential in Docker's store (starts signed out).
  const credentials = createCredentialWarning(`${r.stdout ?? ""}\n${r.stderr ?? ""}`);
  return {
    ok: true, level: failedSteps || credentials ? "warning" : "success", created: n.name, credentials,
    text: `Created ${n.name} (${seen.sandbox.statusText || seen.sandbox.status}).${notes.length ? ` ${notes.join(" ")}` : ""} Next: add it to Herdr, open an agent or a shell, or open it with sbx run.`,
  };
}

/**
 * Delete a sandbox. Forgets its Herdr machine first so Herdr doesn't redial it, then
 * `sbx rm --force` (the confirmation is the panel's), then checks sbx ls. Workspace folders on the
 * host are never touched by this code, and sbx rm doesn't remove bind-mounted host files.
 * opts.skipConfirm: the bulk runner asked once for all; opts.detail: the plan text for the dialog.
 */
export async function remove(deps, name, { skipConfirm = false, detail = "", sessions = null } = {}) {
  deps.progress(`Checking ${name}…`);
  const st = await sandboxState(deps, name);
  if (st.error) return st.error;
  if (!st.sandbox) { deps.store.remove(name); return info(`${name} no longer exists.`); }
  if (!skipConfirm) {
    const yes = await deps.confirm({ title: `Delete ${name}?`, detail: detail || "The sandbox and everything inside it are deleted. Workspace folders on this computer are kept.", confirmLabel: sessions?.working ? "Delete anyway" : "Delete", danger: true });
    if (!yes) return cancelled();
  }
  const ml = await listMachines(deps);
  if (ml.error) return ml.error;
  const found = machineForSandbox(ml.machines, name);
  if (found && found.match !== "name-other-target") {
    const f = await forgetMachine(deps, found.machine.name);
    if (f) return { ...f, text: `${f.text}. ${name} was not deleted.` };
  }
  deps.store.remove(name);
  deps.progress(`Deleting ${name}…`);
  deps.note(name, "rm");
  const r = await call(deps, "sbx", removeArgv(name), TIMEOUTS.stop);
  if (r.spawnError) return fail(r.spawnError);
  if (r.code !== 0) {
    const failure = fail(classifySbxError(r.stderr), { title: `sbx couldn't delete ${name}`, detail: detailOf(r) });
    return { ...failure, text: `${failure.text}.${found && found.match !== "name-other-target" ? ` It was removed from Herdr; use Add to Herdr if you keep it.` : ""}` };
  }
  deps.progress(`Verifying that ${name} is gone…`);
  const seen = await waitFor(deps, () => sandboxState(deps, name), s => !s.sandbox, TIMEOUTS.verifyState);
  if (seen.error) return seen.error;
  if (seen.sandbox) return fail("sbx-failed", { title: `${name} is still listed`, detail: `sbx rm exited successfully, but sbx ls still shows "${seen.sandbox.statusText}".` });
  return ok(`Deleted ${name}${found && found.match !== "name-other-target" ? ` and removed "${found.machine.name}" from Herdr` : ""}. Workspace folders on this computer were not touched.`, { removed: name });
}
