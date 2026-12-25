// Network presentation filters (0.4.0). Pure: no "herdr" import.
//
// Ignore list: destinations the person never wants to be asked about (telemetry and the
//   like). Ignoring is a display and notification preference of this panel, stored in the mod's
//   own storage. It is NOT a network rule: nothing is allowed, blocked, approved or dismissed in
//   Docker. Matching requests stay pending in Docker's queue (`sbx policy approval ls`) and stay
//   visible in Activity; they are only left out of the normal approvals list and the counts.
// Rule search: filters the stored rule text sbx lists. Pattern and CIDR hints say which
//   rules *name* a destination; whether it is allowed is only answered by `sbx policy check`.
// Activity history: Clear display hides what is shown; Undo brings exactly that back, and
//   Restore history re-reads what Docker's policy log still holds. Nothing is invented.

export const IGNORE_KEY = "network.ignore";
export const IGNORE_MAX = 500;
const PROTOS = ["tcp", "udp"];
const LABEL = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?|[a-z0-9])$/;
const IPV4 = /^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6 = /^\[?[0-9a-f:.]+\]?$/;

// ---- destinations -------------------------------------------------------------------------

/** "host:443" / "[2001:db8::1]:443" / "host" → { host (lowercase, no brackets), port|null }. */
export function splitTarget(s) {
  const t = String(s ?? "").trim().toLowerCase();
  let m = /^\[([0-9a-f:.]+)\](?::(\d{1,5}))?$/.exec(t);
  if (m) return { host: m[1], port: m[2] ? +m[2] : null };
  m = /^([^:\s]+)(?::(\d{1,5}))?$/.exec(t);
  return m ? { host: m[1].replace(/\.$/, ""), port: m[2] ? +m[2] : null } : { host: t, port: null };
}

/** An approval as a destination: title "host:port", detail "Protocol: TCP\n…" (sbx 0.55, captured live). */
export function approvalTarget(a) {
  const { host, port } = splitTarget(a?.title);
  const p = /Protocol:\s*(TCP|UDP)\b/i.exec(String(a?.detail ?? ""))?.[1]?.toLowerCase() ?? null;
  return { host, port, protocol: p, sandbox: a?.sandbox ?? null };
}

/** An activity entry as a destination (the policy log has no protocol field). */
export function activityTarget(e) {
  const { host, port } = splitTarget(e?.host);
  return { host, port, protocol: e?.proxy === "network" ? null : "tcp", sandbox: e?.sandbox ?? null };
}

// ---- ignore entries -----------------------------------------------------------------------

/**
 * A host or pattern for the ignore list. Exact names, IPs, or wildcards in sbx's own spelling:
 * "*.example.com" (one level below, not example.com) and "**.example.com" (example.com and every
 * subdomain). Refused: "*", "**", a wildcard over a top-level domain, wildcards inside a name.
 * → { ok, host, kind: "exact"|"single"|"multi", error, broad }
 */
export function checkIgnoreHost(input) {
  const s = String(input ?? "").trim().toLowerCase().replace(/\.$/, "");
  const no = error => ({ ok: false, error });
  if (!s) return no("Enter a host, for example http-intake.logs.us5.datadoghq.com or **.datadoghq.com.");
  if (s === "*" || s === "**" || /^\*+\.?$/.test(s)) return no("Ignoring every destination isn't offered: it would hide every approval.");
  if (IPV4.test(s)) return { ok: true, host: s, kind: "exact" };
  if (s.includes(":") && IPV6.test(s)) return { ok: true, host: s.replace(/^\[|\]$/g, ""), kind: "exact" };
  const m = /^(\*\*\.|\*\.)?(.+)$/.exec(s);
  const kind = m[1] === "**." ? "multi" : m[1] === "*." ? "single" : "exact";
  const labels = m[2].split(".");
  if (!labels.every(l => LABEL.test(l))) return no("Letters, digits, dots and hyphens only; a wildcard only at the start (*.name or **.name).");
  if (kind !== "exact" && (labels.length < 2 || (labels.length === 2 && labels[0].length <= 3 && labels[1].length === 2))) return no(`${s} would cover a whole top-level domain.`);
  return { ok: true, host: s, kind, broad: kind === "multi" ? `${m[2]} and every subdomain` : kind === "single" ? `one level below ${m[2]}` : null };
}

/** Whether a host pattern covers a host (same semantics as sbx's rules). */
export function hostCovers(pattern, host) {
  const p = String(pattern ?? "").toLowerCase(), h = String(host ?? "").toLowerCase().replace(/\.$/, "");
  if (!p || !h) return false;
  if (p.startsWith("**.")) { const d = p.slice(3); return h === d || h.endsWith(`.${d}`); }
  if (p.startsWith("*.")) { const d = p.slice(2); return h.endsWith(`.${d}`) && !h.slice(0, -d.length - 1).includes("."); }
  return p === h;
}

/** A validated ignore entry, or { error }. */
export function makeIgnore({ host, port = null, protocol = null, sandbox = null, note = "" } = {}, now = Date.now(), id = null) {
  const h = checkIgnoreHost(host);
  if (!h.ok) return { error: h.error };
  const pt = port === "" || port == null ? null : Number(port);
  if (pt !== null && !(Number.isInteger(pt) && pt >= 1 && pt <= 65535)) return { error: "Ports are 1–65535, or empty for any port." };
  const pr = protocol ? String(protocol).toLowerCase() : null;
  if (pr && !PROTOS.includes(pr)) return { error: "Protocol: TCP, UDP, or any." };
  const sb = sandbox ? String(sandbox) : null;
  if (sb && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(sb)) return { error: "Not a sandbox name." };
  return {
    id: id ?? `ig-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    host: h.host, kind: h.kind, port: pt, protocol: pr, sandbox: sb,
    note: String(note ?? "").replace(/[\x00-\x1f]/g, " ").trim().slice(0, 120), createdAt: now,
  };
}

/** Stored list → valid entries (anything malformed or duplicated is dropped). */
export function normalizeIgnore(raw) {
  const out = [], seen = new Set();
  for (const e of Array.isArray(raw) ? raw : []) {
    if (!e || typeof e !== "object") continue;
    const x = makeIgnore(e, Number.isFinite(e.createdAt) ? e.createdAt : 0, typeof e.id === "string" && /^[\w-]{1,40}$/.test(e.id) ? e.id : null);
    if (x.error) continue;
    const k = ignoreKey(x);
    if (seen.has(k)) continue;
    seen.add(k); out.push(x);
    if (out.length >= IGNORE_MAX) break;
  }
  return out;
}

export const ignoreKey = e => [e.host, e.port ?? "*", e.protocol ?? "*", e.sandbox ?? "*"].join("|");

/**
 * What a copy of the panel changed (before → next), applied to the list now stored: the panel and the
 * approval popup both write it, and neither may undo the other's entries.
 */
export function mergeIgnore(before, next, stored) {
  const keys = l => new Set((l ?? []).map(ignoreKey));
  const had = keys(before), has = keys(next);
  return normalizeIgnore([
    ...(stored ?? []).filter(e => has.has(ignoreKey(e)) || !had.has(ignoreKey(e))),
    ...(next ?? []).filter(e => !had.has(ignoreKey(e))),
  ]);
}

/** Whether an entry covers a destination. Unknown protocol on the request matches only "any". */
export function ignoreMatches(e, t) {
  if (!e || !t || !hostCovers(e.host, t.host)) return false;
  if (e.port != null && e.port !== t.port) return false;
  if (e.protocol && e.protocol !== t.protocol) return false;
  if (e.sandbox && e.sandbox !== t.sandbox) return false;
  return true;
}

export const ignoredBy = (list, t) => (list ?? []).find(e => ignoreMatches(e, t)) ?? null;

/** Approvals split for display: { visible, ignored: [{ approval, entry }] }. */
export function splitApprovals(approvals, list) {
  const visible = [], ignored = [];
  for (const a of approvals ?? []) {
    const e = ignoredBy(list, approvalTarget(a));
    if (e) ignored.push({ approval: a, entry: e }); else visible.push(a);
  }
  return { visible, ignored };
}

/** The counts the badge and tabs show: pending = not ignored. */
export function approvalCounts(approvals, list) {
  const s = splitApprovals(approvals, list);
  return { pending: s.visible.length, ignored: s.ignored.length, total: (approvals ?? []).length };
}

/**
 * The scopes offered for "Always ignore…" on one approval, narrowest first.
 * http-intake.logs.us5.datadoghq.com:443 in s1 → exact:443 in s1, exact any sandbox, **.datadoghq.com any sandbox.
 */
export function ignoreChoices(a) {
  const t = approvalTarget(a);
  const out = [];
  const add = (label, o) => { const e = makeIgnore(o, 0, "preview"); if (!e.error && !out.some(x => ignoreKey(x.entry) === ignoreKey(e))) out.push({ label, entry: e }); };
  if (t.sandbox) add(`${t.host}${t.port ? `:${t.port}` : ""} in ${t.sandbox} only`, { host: t.host, port: t.port, protocol: t.protocol, sandbox: t.sandbox });
  add(`${t.host}${t.port ? `:${t.port}` : ""} in every sandbox`, { host: t.host, port: t.port, protocol: t.protocol });
  const labels = t.host.split(".");
  if (!IPV4.test(t.host) && !t.host.includes(":") && labels.length >= 3) {
    const keep = labels.at(-2).length <= 3 && labels.at(-1).length === 2 && labels.length >= 4 ? 3 : 2; // example.co.uk keeps three
    const dom = labels.slice(-keep).join(".");
    add(`${dom} and every subdomain, any port, every sandbox`, { host: `**.${dom}` });
  }
  return out;
}

/** Before adding: what an entry would hide now. */
export function ignorePreview(entry, { approvals = [], activity = [] } = {}) {
  const apps = approvals.filter(a => ignoreMatches(entry, approvalTarget(a)));
  const hosts = [...new Set(activity.filter(e => ignoreMatches(entry, activityTarget(e))).map(e => e.host))];
  return { approvals: apps.length, activityHosts: hosts };
}

/** One line describing an entry. */
export function describeIgnore(e) {
  const what = e.kind === "multi" ? `${e.host.slice(3)} and every subdomain` : e.kind === "single" ? `any name one level below ${e.host.slice(2)}` : e.host;
  return [what, e.port ? `port ${e.port}` : "any port", e.protocol ? e.protocol.toUpperCase() : "any protocol", e.sandbox ? `only ${e.sandbox}` : "every sandbox"].join(" · ");
}

// ---- rule search -----------------------------------------------------------------

const ipNum = ip => ip.split(".").reduce((n, o) => n * 256 + +o, 0);
function cidrCovers(cidr, ip) {
  const m = /^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/.exec(cidr);
  if (!m || !IPV4.test(m[1]) || !IPV4.test(ip)) return false;
  const bits = +m[2];
  if (bits === 0) return true;
  const mask = bits === 32 ? 0xffffffff : (~(2 ** (32 - bits) - 1)) >>> 0;
  return ((ipNum(m[1]) & mask) >>> 0) === ((ipNum(ip) & mask) >>> 0);
}

/** One stored resource ("host", "host:443", "*.d", "10.0.0.0/8:5432", "[::1]:80") → {host, port}. */
export function splitResource(r) {
  const s = String(r ?? "").toLowerCase();
  const m = /^(.*\/\d{1,3})(?::(\d{1,5}))?$/.exec(s); // CIDR with an optional port
  if (m && !s.startsWith("[")) return { host: m[1], port: m[2] ? +m[2] : null };
  return splitTarget(s);
}

/**
 * How a rule resource relates to a searched destination (never a policy decision):
 * "text" (the text contains the query), "pattern" (a wildcard names the host), "cidr" (a range
 * contains the IP), or null. A port in the query must equal the resource's port, or the resource has none.
 */
export function resourceMatch(resource, query) {
  const q = String(query ?? "").trim().toLowerCase();
  if (!q) return "text";
  const r = splitResource(resource), t = splitTarget(q);
  const portOk = t.port == null || r.port == null || r.port === t.port;
  if (String(resource).toLowerCase().includes(q)) return "text";
  if (!portOk || !t.host) return null;
  if (r.host.includes("/") && IPV4.test(t.host) && cidrCovers(r.host, t.host)) return "cidr";
  if (r.host === "**" || ((r.host.startsWith("*.") || r.host.startsWith("**.")) && hostCovers(r.host, t.host))) return "pattern";
  if (r.host === t.host && portOk) return "text";
  return null;
}

/**
 * Filter parsed rules (lib/policy.js parsePolicy). f = { query, port, protocol: "tcp"|"udp"|null,
 * sandbox, scope: "global"|"sandbox"|null, decision: "allow"|"deny"|null, source: ruleSource text|null }.
 * → [{ rule, how: Set of match kinds }]
 */
export function filterRules(rules, f = {}, sourceOf = () => null) {
  const port = f.port === "" || f.port == null ? null : +f.port;
  const out = [];
  for (const r of rules ?? []) {
    if (f.decision && r.decision !== f.decision) continue;
    if (f.scope && (r.fallback ? "global" : r.scope) !== f.scope) continue;
    if (f.sandbox && r.scope === "sandbox" && r.sandbox !== f.sandbox && r.appliesTo !== f.sandbox) continue;
    if (f.sandbox && f.scope === "sandbox" && r.scope !== "sandbox") continue;
    if (f.protocol && r.protocols.length && !r.protocols.includes(f.protocol)) continue;
    if (f.protocol && !r.protocols.length && f.protocol === "udp" && r.decision === "allow") continue; // allows default to TCP
    if (f.source && sourceOf(r) !== f.source) continue;
    const how = new Set();
    if (r.fallback) { if (!f.query && port == null) how.add("text"); }
    else for (const res of r.resources) {
      if (port != null && splitResource(res).port != null && splitResource(res).port !== port) continue;
      const m = resourceMatch(res, f.query);
      if (m) how.add(m);
    }
    if (how.size) out.push({ rule: r, how });
  }
  return out;
}

// ---- activity history -------------------------------------------------------------

/** Clear display: remember what was shown so Undo can bring exactly that back. */
export function clearHistory(n, now = Date.now()) {
  n.undo = { entries: n.entries, clearedAt: n.clearedAt, at: now };
  n.clearedAt = now; n.entries = [];
  return n;
}

/** Undo the last clear (only that one). Entries seen since stay. */
export function undoClear(n) {
  if (!n.undo) return false;
  const keep = new Map(n.entries.map(e => [e.key, e]));
  for (const e of n.undo.entries) if (!keep.has(e.key)) keep.set(e.key, e);
  const t = e => Date.parse(e.lastSeen ?? "") || 0;
  n.entries = [...keep.values()].sort((a, b) => t(b) - t(a));
  n.clearedAt = n.undo.clearedAt; n.undo = null;
  return true;
}

/** Restore history: show everything again; the caller reloads Docker's log (what it still holds). */
export function restoreHistory(n) {
  n.clearedAt = 0; n.undo = null;
  return n;
}
