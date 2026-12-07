// Docker Sandboxes MCP servers. Pure: no "herdr" import.
//
// Verified live with sbx 0.55:
// - `mcp ls --json`: [{name, transport, status, type, gateway: {name, local, operator, decision,
//   signed_in_as}}]. signed_in_as is the Docker account: dropped here, never shown.
// - `mcp load NAME --sandbox S` needs a running sandbox; the load survives stop and start; loading
//   twice is accepted. A sandbox created with --static-mcp still accepts loads, and inspect's
//   mcp_servers lists the static set and later loads together.
// - `mcp rm` (registration) does NOT unload the server from sandboxes: inspect keeps listing it
//   until `mcp unload` (which still works after the registration is gone).
// - `mcp rm` asks for confirmation; under --no-input it needs --force.
// - Inside a sandbox the gateway shows up as MCP_GATEWAY_URL (names only were read).
import { redactText } from "./redact.js";
import { validSandboxName } from "./sbx.js";

const asJson = t => (typeof t === "string" ? (t.trim() ? JSON.parse(t) : null) : t);
export const validMcpName = n => typeof n === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(n);

/** `sbx mcp ls --json` → [{ name, transport, status, type, gateway: {name, local, operator}, detail }]. */
export function parseMcpList(text) {
  const d = asJson(text);
  const list = Array.isArray(d) ? d : Array.isArray(d?.servers) ? d.servers : [];
  return list.filter(x => x && typeof x === "object" && typeof x.name === "string").map(x => ({
    name: x.name,
    transport: x.transport ?? null,
    status: x.status ?? null,
    type: x.type ?? null,
    // signed_in_as (the Docker account) is deliberately not copied.
    gateway: x.gateway && typeof x.gateway === "object" ? { name: x.gateway.name ?? null, local: !!x.gateway.local, operator: x.gateway.operator ?? null } : null,
    detail: typeof x.detail === "string" ? redactText(x.detail) : typeof x.next_step === "string" ? redactText(x.next_step) : null,
  }));
}

/** Arguments for display: secret-looking values (and the value after a secret-named flag) masked. */
export function redactArgv(argv) {
  const out = [];
  let maskNext = false;
  for (const a of (argv ?? []).map(String)) {
    if (maskNext) { out.push("••••••"); maskNext = false; continue; }
    if (/^--?[A-Za-z0-9_-]*(token|secret|password|passwd|api[-_]?key|apikey|auth|credential)[A-Za-z0-9_-]*$/i.test(a)) { out.push(a); maskNext = true; continue; }
    out.push(redactText(a));
  }
  return out;
}

/** `sbx mcp inspect NAME --json` → { name, type, command (redacted argv), url (redacted), requiresOauth, headerNames }. */
export function parseMcpInspect(text) {
  const d = asJson(text) ?? {};
  const headers = Array.isArray(d.headers) ? d.headers : d.headers && typeof d.headers === "object" ? Object.keys(d.headers) : [];
  return {
    name: String(d.name ?? ""),
    type: d.type ?? null,
    command: Array.isArray(d.command) ? redactArgv(d.command) : null,
    url: typeof d.url === "string" ? redactText(d.url.replace(/\?.*$/, "?…")) : null,
    requiresOauth: !!d.requires_oauth,
    // Header values can hold tokens: only names are kept.
    headerNames: headers.map(h => String(typeof h === "string" ? h.split(":")[0] : h?.name ?? "")).filter(Boolean),
  };
}

/**
 * Which sandboxes list each server (from parsed `sbx inspect` of each sandbox: {name, state,
 * mcpMode, staticMcp}) and which listed servers are no longer registered.
 * → { loadedIn: Map<server, [{sandbox, running}]>, dangling: [{server, sandbox, running}] }
 */
export function loadedMap(inspects, registered) {
  const names = new Set((registered ?? []).map(r => r.name));
  const loadedIn = new Map(), dangling = [];
  for (const s of inspects ?? []) {
    for (const server of s.staticMcp ?? []) {
      const at = { sandbox: s.name, running: s.state === "running", static: s.mcpMode === "static" };
      if (!names.has(server)) dangling.push({ server, ...at });
      if (!loadedIn.has(server)) loadedIn.set(server, []);
      loadedIn.get(server).push(at);
    }
  }
  return { loadedIn, dangling };
}

/**
 * Registering a server. o = { name, kind: "url"|"command", url, command, args: [..], dir }.
 * URL servers may start sbx's OAuth flow, so they run in a terminal (interactive: true).
 * Values use --flag=value so one that starts with "-" can't become a flag.
 * → { errors, warnings, argv, interactive }
 */
export function addArgv(o, { existing = [] } = {}) {
  const errors = [], warnings = [];
  const name = String(o.name ?? "").trim();
  if (!validMcpName(name)) errors.push("Name: letters, numbers, dots, hyphens and underscores (up to 64), starting with a letter or number.");
  else if (existing.some(e => e.name === name)) errors.push(`${name} is already registered. Remove it first, or choose another name.`);
  const a = ["mcp", "add", name];
  let interactive = false;
  if (o.kind === "url") {
    const url = String(o.url ?? "").trim();
    if (/^http:\/\//i.test(url)) errors.push("Use an https:// address.");
    else if (!/^(https:\/\/[^\s/]+\S*|dhi\.io\/[A-Za-z0-9._/-]+(:[A-Za-z0-9._-]+)?(@sha256:[a-f0-9]{64})?)$/.test(url)) errors.push("An https:// address (remote endpoint, registry or manifest URL) or a dhi.io image.");
    if (/[?&][^=]*(key|token|secret|password)[^=]*=/i.test(url)) errors.push("Don't put a key or token in the address: sbx stores it in plain configuration. Register without it and add the credential as a secret.");
    a.push(`--url=${url}`);
    interactive = true;
    warnings.push("If the server uses sign-in (OAuth), sbx starts it in the terminal and opens a browser.");
  } else if (o.kind === "command") {
    const command = String(o.command ?? "").trim();
    if (!command) errors.push("Enter the program to run.");
    else if (/[\x00-\x1f]/.test(command) || /^-/.test(command)) errors.push("Not a program name or path.");
    const args = (o.args ?? []).map(String).filter(x => x !== "");
    for (const x of args) if (x.includes(",")) errors.push(`${x}: sbx reads --args as a comma-separated list, so an argument can't contain a comma.`);
    else if (/[\x00-\x1f]/.test(x)) errors.push("An argument contains control characters.");
    if (args.some(x => /^-?-?[A-Za-z0-9_-]*(token|secret|password|api[-_]?key)/i.test(x) || redactText(x) !== x)) warnings.push("An argument looks like a credential: sbx stores the command line in plain configuration. Prefer an environment variable or a secret.");
    const dir = String(o.dir ?? "").trim();
    if (dir && !/^(\/|[A-Za-z]:[\\/])/.test(dir)) errors.push("Working folder: an absolute path.");
    a.push(`--command=${command}`);
    for (const x of args) a.push(`--args=${x}`);
    if (dir) a.push(`--dir=${dir}`);
    warnings.push("sbx runs this program on this computer, with your permissions, whenever a sandbox's MCP gateway starts it (sbx calls local commands development only). Use a program you trust, outside folders sandboxes can write to.");
  } else errors.push("Choose a URL or a local command.");
  return { errors, warnings, argv: errors.length ? null : interactive ? a : ["--no-input", ...a], interactive };
}

const sb = s => { if (!validSandboxName(s)) throw new Error("invalid sandbox name"); return s; };
const nm = n => { if (!validMcpName(n)) throw new Error("invalid MCP server name"); return n; };
export const loadArgv = (name, sandbox) => ["--no-input", "mcp", "load", nm(name), "--sandbox", sb(sandbox)];
export const unloadArgv = (name, sandbox) => ["--no-input", "mcp", "unload", nm(name), "--sandbox", sb(sandbox)];
export const removeArgv = name => ["--no-input", "mcp", "rm", "--force", nm(name)];
/** OAuth (re)authorization runs in a terminal: sbx opens a browser and waits. */
export const authArgv = name => ["mcp", "auth", nm(name)];

/**
 * What removing a registration involves: sbx leaves it loaded in sandboxes, so the panel unloads it
 * from running ones first; stopped ones keep listing it until unloaded while running.
 */
export function removePlan(name, loadedIn) {
  const at = loadedIn?.get(name) ?? [];
  return {
    unloadFrom: at.filter(x => x.running).map(x => x.sandbox),
    staysIn: at.filter(x => !x.running).map(x => x.sandbox),
  };
}

/** Plain-language status for a row. */
export function statusText(s) {
  const st = String(s.status ?? "unknown");
  const where = s.gateway ? `${s.gateway.local ? "runs on this computer" : `gateway ${s.gateway.name ?? "?"}`}${s.gateway.operator ? `, ${s.gateway.operator}` : ""}` : null;
  return [st === "ready" ? "Ready" : st.replace(/[-_]/g, " "), s.transport, where].filter(Boolean).join(" · ");
}
