// Actionable diagnostics and the copyable, redacted report. Pure.
// Each diagnostic: {code, title, detail, fix?: {action, label}, command?: string}.
// `action` ids are handled by the view (main.js); `command` is something the
// person may copy and run themselves.

import { safeText } from "./redact.js";

const D = {
  "sbx-not-found": { title: "Docker Sandboxes isn't installed", detail: "Herdr couldn't run sbx. Install Docker Sandboxes (docs.docker.com/ai/sandboxes), then run this mod's installer again so it records where sbx is.", fix: { action: "refresh", label: "Check again" } },
  "hc-not-found": { title: "Herdr Core isn't available", detail: "Herdr couldn't run hc. Update Herdr Desktop, which installs Herdr Core, or install hc from herdr.dev.", fix: { action: "refresh", label: "Check again" } },
  "sbx-daemon-down": { title: "The Docker Sandboxes daemon isn't running", detail: "sbx couldn't reach sandboxd. Starting it doesn't start any sandbox.", fix: { action: "daemon-start", label: "Start daemon" }, command: "sbx daemon start" },
  "sbx-daemon-restart": { title: "Docker Sandboxes was updated and its daemon must restart", detail: "Restarting the daemon stops every running sandbox, so this panel doesn't do it. Save your work, then run the command yourself.", command: "sbx daemon restart" },
  "sbx-login": { title: "Docker sign-in needed", detail: "sbx needs an active Docker login for sandboxes and for the *.sbx SSH endpoint. Sign in from a terminal.", command: "sbx login" },
  "sbx-virtualization": { title: "No hardware virtualization", detail: "Sandboxes are microVMs and need virtualization (KVM on Linux, the hypervisor on macOS and Windows). On a VM, enable nested virtualization.", command: "sbx diagnose" },
  "sbx-unsupported": { title: "Unsupported Docker Sandboxes version", detail: "This sbx doesn't accept a command or flag the mod needs. Update Docker Sandboxes." },
  "sbx-too-old": { title: "Docker Sandboxes is too old", detail: "Update Docker Sandboxes to 0.54 or later." },
  "sbx-missing-sandbox": { title: "The sandbox no longer exists", detail: "sbx doesn't know this sandbox any more (removed outside this panel).", fix: { action: "refresh", label: "Refresh" } },
  "sbx-boot-timeout": { title: "The sandbox didn't finish starting", detail: "Docker reported that the sandbox's inner Docker daemon didn't start in time. This happens on busy hosts or when several sandboxes start at once.", fix: { action: "retry", label: "Retry" } },
  "sbx-network": { title: "A download failed", detail: "sbx couldn't reach a registry. On IPv4-only networks an IPv6 address can fail; retrying usually works.", fix: { action: "retry", label: "Retry" } },
  "sbx-policy": { title: "Blocked by a network policy", detail: "A Docker Sandboxes network policy blocked a request. Check the rules with `sbx policy ls`; this panel never adds allow rules on its own.", command: "sbx policy ls" },
  "sbx-failed": { title: "sbx reported an error", detail: "", fix: { action: "retry", label: "Retry" } },
  "ssh-not-configured": { title: "The *.sbx SSH endpoint isn't set up", detail: "Herdr reaches sandboxes over SSH through Docker's endpoint. `sbx setup ssh` writes a generated config and adds one Include line to ~/.ssh/config. It's idempotent and `sbx setup ssh remove` undoes it.", fix: { action: "setup-ssh", label: "Set up SSH…" }, command: "sbx setup ssh" },
  "ssh-missing": { title: "No SSH client found", detail: "Herdr Core connects through the system's ssh. Install OpenSSH (on Windows: Settings → Optional features → OpenSSH Client)." },
  "ssh-timeout": { title: "Connecting timed out", detail: "Herdr Core didn't finish connecting to the sandbox in time. Check that `ssh <name>.sbx true` works in a terminal; it shows any prompt or error that blocks Herdr.", fix: { action: "retry", label: "Retry" } },
  "remote-core-missing": { title: "Herdr Core isn't installed in the sandbox", detail: "Herdr can copy this computer's Herdr Core into the sandbox (`hc machine add --install`). It downloads the matching Linux build when this computer's differs.", fix: { action: "register-install", label: "Install and add…" } },
  "remote-install-failed": { title: "Installing Herdr Core in the sandbox failed", detail: "Nothing was changed in the sandbox. Check its network policy and free disk space, then retry.", fix: { action: "retry", label: "Retry" } },
  "remote-core-incompatible": { title: "The sandbox's Herdr Core is incompatible", detail: "The core there is too old or from another generation. Herdr can replace it with this computer's (`hc machine update`); its terminals keep running.", fix: { action: "update-core", label: "Update core…" } },
  "name-conflict": { title: "A Herdr machine already has this name", detail: "Another machine uses this sandbox's name and points elsewhere. It's left unchanged: rename or remove it in Settings → Machines, then try again." },
  "already-added": { title: "Already in Herdr", detail: "This sandbox is already a Herdr machine." },
  "stale-registration": { title: "Registration for a sandbox that no longer exists", detail: "Herdr still redials it. Remove it if you no longer need it.", fix: { action: "forget-stale", label: "Remove…" } },
  "machine-unreachable": { title: "Herdr can't reach the sandbox", detail: "Check that the sandbox is running and that `ssh <name>.sbx true` works. Herdr retries on its own about every 30 seconds.", fix: { action: "repair", label: "Repair" } },
  "machine-needs-login": { title: "Herdr needs a login for this machine", detail: "Run the login in a terminal; Herdr opens one for you.", fix: { action: "login", label: "Log in…" } },
  "auth-failed": { title: "Authentication failed", detail: "The SSH endpoint refused the login. It's gated by your Docker login: run `sbx login`, then retry. No credentials are read or copied by this panel.", command: "sbx login" },
  "hc-failed": { title: "Herdr Core reported an error", detail: "", fix: { action: "retry", label: "Retry" } },
};

export function diagnostic(code, extra = {}) {
  const d = D[code] ?? D["sbx-failed"];
  return { code, ...d, ...extra, detail: extra.detail ? `${d.detail ? d.detail + " " : ""}${extra.detail}`.trim() : d.detail };
}

// Maps an `hc machine add` failure ({kind, message}) to a diagnostic code.
export function classifyMachineAddError(err, { timedOut = false } = {}) {
  if (timedOut) return "ssh-timeout";
  const kind = err?.kind ?? "";
  const msg = String(err?.message ?? "");
  if (kind === "hc_missing") return "remote-core-missing";
  if (kind === "install_failed") return "remote-install-failed";
  if (kind === "incompatible") return "remote-core-incompatible";
  if (kind === "name_taken") return "name-conflict";
  if (kind === "already_added") return "already-added";
  if (/permission denied|publickey|authentication|not signed in|sbx login/i.test(msg)) return "auth-failed";
  if (/timed? ?out|timeout/i.test(msg)) return "ssh-timeout";
  if (/could not resolve|no such host|not configured|bad configuration/i.test(msg)) return "ssh-not-configured";
  if (/polic(y|ies)|blocked/i.test(msg)) return "sbx-policy";
  if (kind === "unreachable") return "machine-unreachable";
  return "hc-failed";
}

/** exec() rejected: the program couldn't start. */
export function classifySpawnError(tool, error) {
  const s = String(error?.message ?? error ?? "");
  if (/timed? ?out|timeout/i.test(s)) return tool === "hc" ? "ssh-timeout" : "sbx-failed";
  if (tool === "sbx") return "sbx-not-found";
  if (tool === "hc") return "hc-not-found";
  if (tool === "ssh") return "ssh-missing";
  return "sbx-failed";
}

/**
 * The copyable report. info: {
 *   mod: {version, build, commit, installedAt}, host: {platform, arch},
 *   versions: {desktop, hc, sbxClient, sbxServer, sbxApi}, daemon, checks: parseDiagnose(),
 *   caps: {name: {available, reason}}, warnings: [{code,text}],
 *   rows: buildRows(), stale: staleRegistrations(), errors: [{at, text}], ssh: {configured, warnings}
 * } home: for path shortening. Never includes environment values or file contents.
 */
export function buildReport(info, home) {
  const L = [];
  const v = x => (x == null || x === "" ? "unknown" : String(x));
  L.push("# Docker Sandboxes for Herdr: diagnostic report", "");
  L.push(`- Mod: ${v(info.mod?.version)} (build ${v(info.mod?.build)}, commit ${v(info.mod?.commit)})`);
  L.push(`- Host: ${v(info.host?.platform)} ${v(info.host?.arch)}`);
  L.push(`- Herdr Desktop: ${v(info.versions?.desktop)} · Herdr Core: ${v(info.versions?.hc)}`);
  L.push(`- Docker Sandboxes: client ${v(info.versions?.sbxClient)}, daemon ${v(info.versions?.sbxServer)} (API ${v(info.versions?.sbxApi)}), daemon status ${v(info.daemon)}`);
  L.push(`- *.sbx SSH endpoint: ${info.ssh == null ? "not checked" : info.ssh.configured ? "configured" : "not configured"}`);
  L.push("", "## Capabilities");
  for (const [k, c] of Object.entries(info.caps ?? {})) L.push(`- ${k}: ${c.available ? "yes" : `no (${c.reason ?? "unavailable"})`}`);
  if (info.warnings?.length || info.ssh?.warnings?.length) {
    L.push("", "## Warnings");
    for (const w of [...(info.warnings ?? []), ...(info.ssh?.warnings ?? [])]) L.push(`- [${w.code}] ${w.text}`);
  }
  if (info.checks?.length) {
    L.push("", "## sbx diagnose");
    for (const c of info.checks) L.push(`- ${c.status}: ${c.name}${c.message ? ` (${c.message})` : ""}`);
  }
  L.push("", "## Sandboxes");
  if (!info.rows?.length) L.push("- none");
  for (const r of info.rows ?? []) {
    const s = r.sessions ?? {};
    L.push(`- ${r.name}: docker ${r.lifecycle}; herdr ${r.registration?.kind}${r.registration?.machine ? ` "${r.registration.machine}"` : ""}` +
      `${r.connection ? `, ${r.connection}` : ""}${r.machine?.version ? `, remote core ${r.machine.version}` : ""}; agent ${v(r.agent)}; ` +
      `${s.spaces ?? 0} spaces, ${s.terminals ?? 0} terminals, ${s.agents ?? 0} agents` +
      `${r.warnings?.length ? `; warnings: ${r.warnings.map(w => w.code).join(", ")}` : ""}`);
  }
  if (info.probes && Object.keys(info.probes).length) {
    L.push("", "## Agent sign-in checks (read-only, values never collected)");
    for (const [name, pr] of Object.entries(info.probes)) {
      L.push(`- ${name} at ${v(pr.time)}: auth.json ${v(pr.auth)}; config ${v(pr.config)}; codex processes ${v(pr.codex)}`);
      for (const f of pr.findings ?? []) L.push(`  - [${f.level}] ${f.text}`);
    }
  }
  if (info.envChecks && Object.keys(info.envChecks).length) {
    L.push("", "## Herdr environment in sandboxes (names only)");
    for (const [name, e] of Object.entries(info.envChecks)) {
      L.push(`- ${name} at ${e.at ? new Date(e.at).toISOString() : "?"}: ${e.ok ? (e.changed ? "refreshed" : "ok") : "not fixed"}${e.detail ? `; ${e.detail}` : ""}${e.text ? `; ${e.text}` : ""}`);
    }
  }
  if (info.stale?.length) {
    L.push("", "## Registrations without a sandbox");
    for (const s of info.stale) L.push(`- ${s.machine} → ${s.target} (${s.state})`);
  }
  if (info.errors?.length) {
    L.push("", "## Recent errors");
    for (const e of info.errors.slice(-20)) L.push(`- ${e.at ? new Date(e.at).toISOString() : ""} ${e.text}`);
  }
  L.push("", "_Redacted: token-like values, secret-named settings and the home folder are masked. No environment values or credential files are read._");
  return L.map(line => safeText(line, { home, max: 2000 })).join("\n");
}
