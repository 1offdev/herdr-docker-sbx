// Docker Sandboxes CLI integration: argument builders and output parsers.
// Pure functions only (no "herdr" imports), so Node tests can load them.
// Every command is an argv array for exec(): never a shell string.

import { windowsReservedName } from "./platform.js";

// Sandbox names as sbx 0.55 documents them (`sbx run --help`, --name): 2–63
// ASCII letters, numbers, hyphens or periods; each dot-separated part starts
// and ends with a letter or number; "default" is reserved; on Windows, device
// names such as "con" are reserved too. They are also SSH host labels (<name>.sbx).
export function validSandboxName(value, platform) {
  return typeof value === "string" && value.length >= 2 && value.length <= 63 && value.toLowerCase() !== "default" &&
    value.split(".").every(part => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(part)) &&
    !(platform === "win32" && windowsReservedName(value));
}

function name(value) {
  if (!validSandboxName(value)) throw new Error(`Not a valid sandbox name: ${JSON.stringify(String(value)).slice(0, 80)}`);
  return value;
}

// argv builders. Global flags first; --no-input makes sbx fail instead of prompting.
// `caps` (lib/caps.js) picks flag spellings that differ between releases.
export const sbxArgs = {
  version: () => ["--no-input", "version", "--json"],
  help: path => [...path, "--help"],
  list: () => ["--no-input", "ls", "--json"],
  inspect: n => ["--no-input", "inspect", name(n), "--json"],
  // There is no `sbx start` (0.54, 0.55): `sbx stop --help` says stopped
  // sandboxes "can be restarted with sbx run". --detach starts it without
  // attaching; with --name and no agent, the existing sandbox is reused.
  // The runner checks the sandbox exists first: for a missing name, run would
  // try to create one.
  start: (n, caps = {}) => ["--no-input", "run", caps.detachFlag || "--detach", ...(caps.noProgress ? ["--no-progress"] : []), "--name", name(n)],
  // Docker's own agent launcher, re-attaching to an existing sandbox (interactive, so no --no-input).
  // Only for a sandbox the list shows as running: for a missing name, run would create one.
  attach: n => ["run", "--name", name(n)],
  stop: n => ["--no-input", "stop", name(n)],
  daemonStatus: () => ["--no-input", "daemon", "status", "--json"],
  daemonStart: () => ["--no-input", "daemon", "start"],
  diagnose: () => ["--no-input", "diagnose", "--json"],
  // Writes the generated *.sbx SSH config and an Include in ~/.ssh/config.
  // Idempotent; only after the person confirms.
  setupSsh: () => ["--no-input", "setup", "ssh"],
};

function json(text, fallback) {
  if (text && typeof text === "object") return text;
  const s = String(text ?? "").trim();
  return s ? JSON.parse(s) : fallback;
}

// `sbx ls --json`: v0.54/0.55 print a bare array; older releases wrapped it in
// {sandboxes: [...]}. Unknown fields are kept in `raw`.
export function parseList(text) {
  const data = json(text, []);
  const rows = Array.isArray(data) ? data : Array.isArray(data?.sandboxes) ? data.sandboxes : [];
  return rows.filter(r => r && typeof r === "object").map(r => ({
    name: String(r.name ?? r.Name ?? ""),
    id: r.id ?? null,
    status: normalizeStatus(r.status ?? r.state ?? r.Status),
    statusText: String(r.status ?? r.state ?? r.Status ?? ""),
    agent: typeof (r.agent ?? r.Agent) === "string" ? (r.agent ?? r.Agent) : null,
    workspaces: Array.isArray(r.workspaces) ? r.workspaces.map(String) : r.workspace ? [String(r.workspace)] : [],
    mounts: Array.isArray(r.mounts) ? r.mounts.map(String) : [],
    lastUsedAt: r.last_used_at ?? null,
    createdAt: r.created_at ?? null,
    raw: r,
  })).filter(s => s.name);
}

export function normalizeStatus(value) {
  const s = String(value ?? "").toLowerCase().trim();
  if (s.startsWith("running")) return s.includes("not responding") ? "unresponsive" : "running";
  if (s.startsWith("stopped") || s === "exited" || s === "created") return "stopped";
  if (s.startsWith("starting") || s.startsWith("creating")) return "starting";
  if (s.startsWith("stopping")) return "stopping";
  if (s.startsWith("error") || s.startsWith("failed")) return "error";
  return "unknown";
}

// `sbx version --json`: {client: {version, revision}, server: {state, version, api_version}}.
export function parseVersion(text) {
  const d = json(text, {});
  const clean = v => (typeof v === "string" ? v.replace(/^v/, "") : null);
  return {
    client: clean(d?.client?.version),
    server: clean(d?.server?.version),
    serverState: d?.server?.state ?? null,
    apiVersion: d?.server?.api_version ?? null,
  };
}

// `sbx daemon status --json`: {status, socket, logs}.
export function parseDaemonStatus(text) {
  const d = json(text, {});
  return { status: String(d?.status ?? "unknown"), raw: d };
}

// `sbx diagnose --json`: {version, checks: [{id, name, status, message, detail, hint}], summary}.
export function parseDiagnose(text) {
  const d = json(text, {});
  const checks = Array.isArray(d?.checks) ? d.checks : [];
  return checks.filter(c => c && typeof c === "object").map(c => ({
    id: String(c.id ?? c.name ?? ""),
    name: String(c.name ?? c.id ?? ""),
    status: String(c.status ?? "unknown"),
    message: String(c.message ?? ""),
    hint: String(c.hint ?? ""),
  }));
}

// Classifies sbx stderr into an actionable diagnostic code (lib/diagnose.js).
export function classifySbxError(stderr) {
  const s = String(stderr ?? "");
  if (/needs to restart|daemon restart/i.test(s)) return "sbx-daemon-restart";
  if (/cannot connect|daemon (is )?not running|connection refused|no such file or directory.*sandboxd|sandboxd\.sock/i.test(s)) return "sbx-daemon-down";
  if (/not (signed|logged) in|sbx login|authenticat/i.test(s)) return "sbx-login";
  if (/no hypervisor|\/dev\/kvm|virtuali[sz]ation|HYP mode/i.test(s)) return "sbx-virtualization";
  if (/sandbox\b[^\n]*\b(does not exist|not found)|no such sandbox/i.test(s)) return "sbx-missing-sandbox";
  if (/docker daemon failed to start inside the sandbox/i.test(s)) return "sbx-boot-timeout";
  if (/network is unreachable|dial tcp \[[0-9a-f:]+\]/i.test(s)) return "sbx-network";
  if (/polic(y|ies)|blocked by|denied by/i.test(s)) return "sbx-policy";
  if (/unknown (command|flag)|unknown shorthand/i.test(s)) return "sbx-unsupported";
  return "sbx-failed";
}

// Docker's managed SSH endpoint (after `sbx setup ssh`): <name>.sbx.
export const sshHost = sandbox => name(sandbox) + ".sbx";
