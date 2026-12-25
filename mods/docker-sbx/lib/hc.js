// herdr-core (hc) integration: argv builders and parsers for machine records.
// Pure functions; the mod runs them through herdr's hc()/exec().
// Syntax checked against `hc machine <cmd> --help` and `hc schema` (hc 0.1.23).

import { sshHost, validSandboxName } from "./sbx.js";

// Machine names: we reuse the sandbox name so `hc run --on <name>` and the
// Desktop sidebar read naturally. hc's own default would be the first host
// label only (`a.b.sbx` → `a`), so --name is always passed.
const machineName = m => {
  if (typeof m !== "string" || !m || m.length > 128 || /[\s/\x00-\x1f\x7f]/.test(m) || m.startsWith("-")) {
    throw new Error("Not a valid Herdr machine name.");
  }
  return m;
};

// A terminal on an added machine: `machine/t7`.
const terminalAddress = a => {
  const m = /^([^/]+)\/(t[0-9a-z]{1,15})$/.exec(typeof a === "string" ? a : "");
  if (!m) throw new Error("Not a terminal on a machine.");
  return `${machineName(m[1])}/${m[2]}`;
};

export const hcArgs = {
  version: () => ["--version"],
  help: path => [...path, "--help"],
  machines: () => ["machine", "ls", "--json"],
  // Every live terminal here and on added machines (`machine/t7` addresses).
  terminals: () => ["ls", "--json"],
  // Standard workflow: ssh through Docker's managed <name>.sbx endpoint.
  // --install copies this hc there when it has none or an old one (only after
  // the person agreed; without it a missing core fails with hc_missing).
  add: (sandbox, { install = false, machine = machineNameFor(sandbox) } = {}) => {
    if (!validSandboxName(sandbox)) throw new Error("Not a valid sandbox name.");
    if (!validHcName(machine)) throw new Error("Not a valid Herdr machine name.");
    return ["machine", "add", "--json", "--name", machine, ...(install ? ["--install"] : []), sshHost(sandbox)];
  },
  // Re-adding exactly what the mod removed during a coordinated stop: the same
  // name and target, and the same --via command when that is how it was added.
  readd: ({ name, target, via = false, session = null }) => {
    machineName(name);
    if (typeof target !== "string" || !target || /[\x00-\x1f\x7f]/.test(target)) throw new Error("Not a valid machine target.");
    if (!via && target.startsWith("-")) throw new Error("Not a valid machine target.");
    const s = session ? ["--session", machineName(session)] : [];
    return via ? ["machine", "add", "--json", "--name", name, ...s, "--via", target]
      : ["machine", "add", "--json", "--name", name, ...s, target];
  },
  remove: m => ["machine", "rm", "--json", machineName(m)],
  update: m => ["machine", "update", "--json", machineName(m)],
  // One terminal's state, and text for the program in it (paste + Enter); lib/popup.js says when.
  get: address => ["get", "--json", terminalAddress(address)],
  send: (address, text, ifStatus = null) => {
    if (typeof text !== "string" || !text || text.length > 2000 || /^[-\s]|[\x00-\x1f\x7f]/.test(text)) throw new Error("Not a valid message.");
    if (ifStatus !== null && ifStatus !== "idle" && ifStatus !== "working") throw new Error("Not a state hc send accepts.");
    return ["send", "--json", ...(ifStatus ? ["--if", ifStatus] : []), terminalAddress(address), text];
  },
  // Interactive (a password or code): run in a Herdr terminal, never silently.
  login: m => ["machine", "login", machineName(m)],
};

const parse = text => (typeof text === "string" ? JSON.parse(text.trim() || "{}") : text);

export function parseMachines(text) {
  const data = parse(text);
  const rows = Array.isArray(data?.machines) ? data.machines : Array.isArray(data) ? data : [];
  return rows.filter(m => m && typeof m === "object").map(m => ({
    name: String(m.name ?? ""),
    target: String(m.target ?? ""),
    via: !!m.via,
    state: typeof m.state === "string" ? m.state : "unknown", // connecting | connected | needs_login | unreachable
    why: typeof m.why === "string" ? m.why : null,
    sinceMs: typeof m.since_ms === "number" ? m.since_ms : null,
    version: typeof m.version === "string" ? m.version : null,
    session: typeof m.session === "string" ? m.session : null,
    id: typeof m.id === "string" ? m.id : null,
    temporary: !!m.temporary,
    raw: m,
  })).filter(m => m.name);
}

// `hc ls --json`: {machines: [{name, state}], terminals: [{address, name, agent, state, parent, ...}]}.
export function parseTerminals(text) {
  const data = parse(text);
  const rows = Array.isArray(data?.terminals) ? data.terminals : Array.isArray(data) ? data : [];
  return rows.filter(t => t && typeof t.address === "string");
}

/** `hc get --json` → the state its program reports (idle, working, done, blocked, error), or null. */
export function parseTerminalState(text) {
  const s = parse(text)?.status;
  const w = typeof s === "string" ? s : s?.state;
  return typeof w === "string" && w ? w : null;
}

/** Terminals whose address is on machine `m` (`m/t7`). */
export const terminalsOn = (terminals, m) => (terminals ?? []).filter(t => typeof t?.address === "string" && t.address.startsWith(m + "/"));

// hc errors are {error: {kind, message, hint}} on stderr (or stdout with --json).
export function parseHcError(...texts) {
  for (const text of texts) {
    const s = String(text ?? "").trim();
    if (!s) continue;
    for (const line of [s, ...s.split("\n").reverse()]) {
      try {
        const e = JSON.parse(line)?.error;
        if (e && typeof e === "object") return { kind: String(e.kind ?? "unknown"), message: String(e.message ?? ""), hint: String(e.hint ?? "") };
      } catch { /* not JSON */ }
    }
  }
  const s = texts.map(t => String(t ?? "")).join("\n").trim();
  return s ? { kind: "unknown", message: s, hint: "" } : null;
}

// `hc --version` → "hc 0.1.23".
export function parseHcVersion(text) {
  const m = /\b(\d+\.\d+\.\d+(?:[-+][\w.]+)?)\b/.exec(String(text ?? ""));
  return m ? m[1] : null;
}

/** -1, 0, 1 for dotted numeric versions ("v0.55.0", "0.1.23"); null if unparsable. */
export function compareVersions(a, b) {
  const p = v => (typeof v === "string" && /^v?\d+(\.\d+)*/.test(v) ? v.replace(/^v/, "").split(/[-+]/)[0].split(".").map(Number) : null);
  const x = p(a), y = p(b);
  if (!x || !y) return null;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

// A --via command that reaches the sandbox through `sbx exec`. sbx 0.55's
// `exec --help`: "If the sandbox is stopped, it is started first." Every
// redial of such a machine therefore starts a stopped sandbox.
export const isSbxExecVia = (m, sandbox) =>
  !!m?.via && /(^|[\\/\s"'])sbx(\.exe)?["']?\s+(?:[^|;&]*\s)?exec\b/i.test(m.target) &&
  (!sandbox || new RegExp(`(^|[\\s"'])${sandbox.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[\\s"'])`).test(m.target));

// Which registered machine reaches this sandbox?
//  - "ssh-target": the standard registration (target <name>.sbx or user@<name>.sbx);
//  - "via-sbx-exec": a --via registration through `sbx exec` naming this sandbox;
//  - "name-other-target": a machine with the sandbox's name that points elsewhere
//    (a conflict: shown, never changed).
/**
 * Herdr Core's rule for machine names (hc 0.1.23, verified: "use 1-32 of a-z 0-9 - _ . starting with
 * a letter or digit, not shaped like an id (t7)"). Sandbox names may be longer (63) and use capitals.
 */
export const validHcName = n => typeof n === "string" && /^[a-z0-9][a-z0-9._-]{0,31}$/.test(n) && !/^[a-z]\d+$/.test(n);

/** A short, stable tag for a name (FNV-1a, 6 hex digits). */
const tagOf = s => { let h = 0x811c9dc5; for (const c of String(s)) { h ^= c.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(16).padStart(8, "0").slice(0, 6); };

/**
 * The Herdr machine name for a sandbox: the sandbox name itself when Herdr accepts it, otherwise
 * lowercased, and when still too long, shaped like an id, or taken by another machine, shortened
 * with a tag from the exact name: claude-My-App-Demo → claude-my-app-demo.
 * The machine still points at <exact sandbox name>.sbx, which is how the panel finds it.
 */
export function machineNameFor(sandbox, taken = []) {
  const used = new Set(taken);
  if (validHcName(sandbox) && !used.has(sandbox)) return sandbox;
  const lower = String(sandbox).toLowerCase();
  if (lower !== sandbox && validHcName(lower) && !used.has(lower)) return lower;
  const tag = tagOf(sandbox);
  const stem = lower.slice(0, 32 - tag.length - 1).replace(/[._-]+$/, "") || "sbx";
  return `${stem}-${tag}`;
}

export function machineForSandbox(machines, sandbox) {
  const host = sshHost(sandbox);
  const byTarget = machines.find(m => !m.via && (m.target === host || m.target.endsWith("@" + host)));
  if (byTarget) return { machine: byTarget, match: "ssh-target" };
  const byVia = machines.find(m => isSbxExecVia(m, sandbox));
  if (byVia) return { machine: byVia, match: "via-sbx-exec" };
  const byName = machines.find(m => m.name === sandbox);
  if (byName) return { machine: byName, match: "name-other-target" };
  return null;
}

/** The sandbox name a standard registration points at, or null. */
export function sandboxOfTarget(target) {
  const m = /^(?:[^@\s]+@)?([A-Za-z0-9.-]+)\.sbx$/.exec(String(target ?? ""));
  return m && validSandboxName(m[1]) ? m[1] : null;
}
