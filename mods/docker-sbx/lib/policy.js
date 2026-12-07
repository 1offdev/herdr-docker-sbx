// Network policies, activity and approvals. Pure: no "herdr" import.
//
// Everything here maps to documented sbx 0.55 commands (test/fixtures/sbx-0.55-help/policy_*.txt,
// docs.docker.com/ai/governance/local/*), and the matching rules were verified live on this
// Linux test machine with `sbx policy check`:
// - `*.example.com` matches exactly one label (a.example.com; not example.com, not b.a.example.com);
//   `**.example.com` matches example.com and any depth below it; `**` alone matches every host.
// - A rule without a port covers every port; `host:443` only that port.
// - Allow rules default to TCP; deny rules to TCP and UDP.
// - Rules apply to all sandboxes (global) unless --sandbox scopes them to one. A deny wins over an
//   allow in any scope. sbx refuses an opposite decision for the same resource in the same scope.
// - `sbx policy log` aggregates by host (count, first/last seen); it is not a per-request log.
// - Approvals: a blocked destination that needs approval waits in `sbx policy approval ls`; the
//   request itself was already denied. Allowing records a rule for that one destination and port,
//   scoped to the sandbox that asked. The options come from the approval; the panel never invents any.

import { validSandboxName } from "./sbx.js";

export const PROTOCOLS = ["tcp", "udp"];

const asJson = t => (typeof t === "string" ? (t.trim() ? JSON.parse(t) : null) : t);

function sandboxOfRule(r) {
  for (const v of [r.sandbox_id, r.sandbox, r.scope, r.applies_to]) {
    if (typeof v !== "string") continue;
    const m = /^sandbox:(.+)$/.exec(v);
    if (m) return m[1];
    if (v === r.sandbox_id || v === r.sandbox) return v;
  }
  return null;
}

/** `sbx policy ls [SANDBOX] --json` → { rules: [...] } normalised. */
export function parsePolicy(text) {
  const d = asJson(text) ?? {};
  const rules = Array.isArray(d.rules) ? d.rules : Array.isArray(d) ? d : [];
  return {
    rules: rules.filter(r => r && typeof r === "object").map(r => {
      const actions = Array.isArray(r.actions) ? r.actions.map(String) : [];
      const protocols = [...new Set(actions.map(a => /:(tcp|udp)$/.exec(a)?.[1]).filter(Boolean))];
      return {
        id: String(r.id ?? ""), name: String(r.name ?? r.id ?? ""), policyId: r.policy_id ?? null,
        // sbx 0.55 (captured live): a sandbox rule has scope and applies_to "sandbox:<name>" and
        // sandbox_id "<name>"; global rules have scope "global", applies_to "all".
        scope: /^sandbox(:|$)/.test(String(r.scope ?? "")) ? "sandbox" : String(r.scope ?? "global"),
        appliesTo: typeof r.applies_to === "string" ? r.applies_to.replace(/^sandbox:/, "") : null,
        sandbox: sandboxOfRule(r),
        resourceType: String(r.resource_type ?? "network"), decision: String(r.decision ?? ""),
        resources: Array.isArray(r.resources) ? r.resources.map(String) : [],
        origin: r.origin ?? null, layer: r.layer ?? null, status: r.status ?? "active", editable: r.editable !== false,
        createdVia: r.provenance?.created_via ?? null, protocols, actions,
        http: !!(r.method || r.methods || r.path || r.http),
        // sbx's implicit fallback ("default-deny-all", observed in 0.55): not a rule that beats allows.
        fallback: r.id === "default-deny-all" || /implicit fallback/i.test(String(r.reason ?? "")),
        network: String(r.resource_type ?? "network") === "network" || actions.some(a => a.startsWith("net:")),
        reason: typeof r.reason === "string" ? r.reason : null,
      };
    }).filter(r => r.id),
  };
}

/** Where a rule comes from, in words. */
export function ruleSource(r) {
  if (r.fallback) return "sbx (fallback)";
  if (r.origin === "org" || r.layer === "org") return "your organization";
  if (r.origin === "kit" || r.layer === "kit") return "a kit";
  if (r.createdVia === "provisioned") return "a kit"; // sbx 0.55: the agent kit's rules, made with the sandbox ("kit" in sbx policy ls)
  if (r.createdVia === "default") return "sbx defaults";
  if (r.createdVia === "approval") return "an approval";
  return "added locally";
}

/** "All sandboxes (existing and future)" or "Only <name>". */
export function ruleScopeText(r) {
  if (r.scope === "sandbox") return `Only ${r.sandbox ?? r.appliesTo ?? "one sandbox"}`;
  if (r.scope === "global") return "All sandboxes, existing and future";
  return r.scope;
}

// ---- validating new rules -------------------------------------------------------------------

const LABEL = "(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)";
// A label may contain the single-character glob ? and character classes [12] / [!1].
const GLOB_LABEL = "(?:(?:[A-Za-z0-9?-]|\\[!?[A-Za-z0-9-]+\\])+)";
const PORT = "(?::(\\d{1,5}))?";
const HOST_RE = new RegExp(`^(\\*\\*\\.|\\*\\.)?((?:${GLOB_LABEL}\\.)*${GLOB_LABEL})${PORT}$`);
const IPV4 = "(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)(?:\\.(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)){3}";
const IPV4_RE = new RegExp(`^(${IPV4})(?:/(\\d{1,2}))?${PORT}$`);
const IPV6_PORT_RE = /^\[([0-9A-Fa-f:.]+)\]:(\d{1,5})$/;
const IPV6_CIDR_RE = /^([0-9A-Fa-f:.]+:[0-9A-Fa-f:.]*)\/(\d{1,3})$/;

/**
 * One resource as `sbx policy allow|deny network` accepts it (same forms, refusing what sbx
 * refuses: a bare "*", a bare IPv6 address, an escaped glob). → { ok, kind, text, broad, warning }
 */
export function checkResource(input) {
  const r = String(input ?? "").trim();
  const no = text => ({ ok: false, text });
  if (!r) return no("Empty.");
  if (/[\s,\x00-\x1f\\"'`;|&<>$(){}]/.test(r)) return no("One host, pattern, IP or CIDR per entry, without spaces or quotes.");
  if (r.startsWith("-")) return no("A destination can't start with \"-\".");
  if (r === "**") return { ok: true, kind: "all", broad: "all", warning: "\"**\" matches every host: the sandbox gets unrestricted network access." };
  if (r === "*") return no("\"*\" alone isn't accepted by sbx: use \"**\" for every host or \"*.example.com\" for subdomains.");
  if (/^\*\*?:\d+$/.test(r)) return no("Every host on one port isn't a pattern sbx accepts.");
  let m = IPV6_PORT_RE.exec(r);
  if (m) return portOk(m[2]) ? { ok: true, kind: "ipv6" } : no("Ports are 1–65535.");
  m = IPV6_CIDR_RE.exec(r);
  if (m) {
    const bits = +m[2];
    if (bits > 128) return no("An IPv6 prefix is at most /128.");
    return { ok: true, kind: "cidr6", broad: bits < 32 ? "cidr" : null, warning: bits < 32 ? `/${bits} covers a very large part of the IPv6 internet.` : null };
  }
  if (/^[0-9A-Fa-f]*:[0-9A-Fa-f:]+$/.test(r)) return no("Bracket an IPv6 address with its port ([2001:db8::1]:443) or give a prefix (2001:db8::1/128).");
  m = IPV4_RE.exec(r);
  if (m) {
    if (m[3] && !portOk(m[3])) return no("Ports are 1–65535.");
    const bits = m[2] === undefined ? 32 : +m[2];
    if (bits > 32) return no("An IPv4 prefix is at most /32.");
    if (bits === 0) return { ok: true, kind: "cidr", broad: "all", warning: "/0 matches every IPv4 address." };
    return { ok: true, kind: m[2] !== undefined ? "cidr" : "ip", broad: bits < 16 ? "cidr" : null, warning: bits < 16 ? `/${bits} covers ${2 ** (32 - bits)} addresses.` : null };
  }
  m = HOST_RE.exec(r);
  if (!m) return no("Not a host, wildcard, IP address or CIDR that sbx accepts.");
  if (m[3] && !portOk(m[3])) return no("Ports are 1–65535.");
  const wildcard = m[1] === "**." ? "multi" : m[1] === "*." ? "single" : null;
  const domain = m[2];
  const labels = domain.split(".");
  if (labels.some(l => l.length > 63)) return no("A label is at most 63 characters.");
  // A wildcard over a public suffix (*.com, **.co.uk) is as good as everything.
  if (wildcard && (labels.length === 1 || (labels.length === 2 && labels[0].length <= 3 && labels[1].length === 2))) {
    return { ok: true, kind: "wildcard", wildcard, broad: "tld", warning: `${r} matches whole top-level domains (every site under .${domain}).` };
  }
  if (/[?[]/.test(domain) && labels.length < 2) return no("A glob needs a domain after it.");
  return {
    ok: true, kind: wildcard ? "wildcard" : "host", wildcard,
    text: wildcard === "single" ? `one subdomain level of ${domain} (not ${domain} itself)` : wildcard === "multi" ? `${domain} and every subdomain` : null,
  };
}
const portOk = p => +p >= 1 && +p <= 65535;

/**
 * A rule request from the form. o = { decision: "allow"|"deny", resources: string (comma/space/newline
 * separated), sandbox: name|null, protocols: ["tcp"]|["udp"]|["tcp","udp"]|[] (default) }
 * → { errors, warnings: [{text, confirm}], resources: [..], argv } (argv only when no errors)
 */
export function buildRule(o, { validSandbox = validSandboxName } = {}) {
  const errors = [], warnings = [];
  const decision = o.decision === "deny" ? "deny" : o.decision === "allow" ? "allow" : null;
  if (!decision) errors.push("Choose allow or block.");
  const resources = [...new Set(String(o.resources ?? "").split(/[\s,]+/).map(s => s.trim()).filter(Boolean))];
  if (!resources.length) errors.push("Enter at least one host, pattern, IP or CIDR.");
  if (resources.length > 50) errors.push("At most 50 entries at once.");
  for (const res of resources) {
    const c = checkResource(res);
    if (!c.ok) errors.push(`${res}: ${c.text}`);
    else if (c.broad && decision === "allow") warnings.push({ text: c.warning, confirm: true, broad: c.broad });
  }
  const sandbox = o.sandbox ? String(o.sandbox) : null;
  if (sandbox && !validSandbox(sandbox)) errors.push("Not a sandbox name.");
  const protocols = (o.protocols ?? []).filter(p => PROTOCOLS.includes(p));
  if (decision === "allow" && !sandbox) warnings.push({ text: "This allows every sandbox, existing and future, to reach these destinations.", confirm: true });
  if (protocols.includes("udp") && decision === "allow") warnings.push({ text: "UDP egress is experimental in sbx; it also needs the sandbox's UDP support.", confirm: false });
  if (errors.length) return { errors, warnings, resources };
  const argv = ["--no-input", "policy", decision, "network", ...(sandbox ? ["--sandbox", sandbox] : []), ...(protocols.length ? ["--protocol", protocols.join(",")] : []), resources.join(",")];
  return { errors, warnings, resources, argv, decision, sandbox, protocols };
}

/** Plain-language preview of a rule request (what it affects). */
export function rulePreview(b) {
  const who = b.sandbox ? `only ${b.sandbox}` : "every sandbox, existing and future";
  const proto = b.protocols?.length ? b.protocols.map(p => p.toUpperCase()).join(" and ") : b.decision === "deny" ? "TCP and UDP" : "TCP";
  const lines = b.resources.map(res => {
    const c = checkResource(res);
    const port = /:(\d+)$/.exec(res)?.[1];
    return `${b.decision === "deny" ? "Block" : "Allow"} ${res}${c.text ? ` (${c.text})` : ""}${port ? ` on port ${port}` : " on every port"}`;
  });
  return [...lines, `Applies to ${who}; ${proto}.`, b.decision === "deny" ? "A block wins over any allow rule for the same destination." : "A block rule in any scope still wins over this allow."];
}

/** Remove a rule by its ID (the form sbx documents). Sandbox-scoped rules need --sandbox. */
export function removeRuleArgv(rule) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(rule.id)) throw new Error("invalid rule id");
  if (rule.scope === "sandbox" && rule.sandbox && !validSandboxName(rule.sandbox)) throw new Error("invalid sandbox name");
  return ["--no-input", "policy", "rm", "network", ...(rule.scope === "sandbox" && rule.sandbox ? ["--sandbox", rule.sandbox] : []), "--id", rule.id, "--force"];
}

/** `sbx policy check network [--sandbox S] TARGET --json` argv; TARGET as typed (host, host:port, IP, URL). */
export function checkArgv(target, sandbox = null, protocol = null) {
  const t = String(target ?? "").trim();
  if (!t || /[\s\x00-\x1f]/.test(t) || t.startsWith("-") || t.length > 2048) throw new Error("invalid target");
  if (sandbox && !validSandboxName(sandbox)) throw new Error("invalid sandbox name");
  if (protocol && !PROTOCOLS.includes(protocol)) throw new Error("invalid protocol");
  return ["--no-input", "policy", "check", "network", ...(sandbox ? ["--sandbox", sandbox] : []), ...(protocol ? ["--protocol", protocol] : []), "--json", t];
}

export function parseCheck(text) {
  const d = asJson(text) ?? {};
  return {
    allowed: d.allowed === true, target: d.target ?? d.resource_value ?? null, context: d.context ?? null,
    // sbx 0.55: a matching rule is named "local:<id>"; the fallback has deny_kind "implicit" and no rule.
    rule: typeof d.rule === "string" ? d.rule.replace(/^[a-z]+:/, "") : null, reason: d.reason ?? null, denyKind: d.deny_kind ?? null, governance: !!d.governance?.active,
  };
}

// ---- activity (sbx policy log) --------------------------------------------------------------

/**
 * `sbx policy log --json` → entries. Documented form: {updated_at, allowed: [...], blocked: [...]};
 * each entry has sandbox_id, host, proxy_type, rule, reason, count, first_seen, last_seen.
 * names: Map(sandbox id → name) from `sbx ls --json`.
 */
export function parseLog(text, names = new Map()) {
  const d = asJson(text) ?? {};
  const one = (e, result) => ({
    key: `${result}|${e.sandbox_id ?? e.sandbox ?? ""}|${e.host ?? ""}|${e.proxy_type ?? ""}|${e.rule ?? ""}`,
    result, sandboxId: e.sandbox_id ?? null,
    // sbx 0.55 puts the sandbox's name in sandbox_id (captured live); a UUID is mapped through names.
    sandbox: names.get(e.sandbox_id) ?? e.sandbox ?? e.sandbox_name ?? (e.sandbox_id ? String(e.sandbox_id) : "unknown"),
    host: String(e.host ?? ""), proxy: e.proxy_type ?? null, rule: ruleIdOf(e.rule), ruleText: e.rule ?? null, reason: e.reason ?? null, type: e.type ?? "network",
    count: Number(e.count ?? 1) || 1, firstSeen: e.first_seen ?? null, lastSeen: e.last_seen ?? null,
  });
  const entries = [...(Array.isArray(d.allowed) ? d.allowed : []).map(e => one(e, "allowed")), ...(Array.isArray(d.blocked) ? d.blocked : []).map(e => one(e, "blocked"))];
  return { updatedAt: d.updated_at ?? null, entries };
}

/** The rule a log entry names: sbx 0.55 writes a sentence ('denied: rule "local:<id>" matched …'). */
export function ruleIdOf(text) {
  if (typeof text !== "string" || !text) return null;
  const m = /rule "(?:[a-z]+:)?([^"]+)"/.exec(text);
  if (m) return m[1];
  if (/^no applicable polic/i.test(text)) return "default-deny-all";
  return text.length <= 80 ? text : null;
}

/** The host and port of a log entry ("api.example.com:443" → {host, port}). */
export function splitHostPort(h) {
  const m = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(String(h ?? ""));
  return m ? { host: m[1], port: m[2] ? +m[2] : null } : { host: String(h ?? ""), port: null };
}

/**
 * Merge a new snapshot into the shown history. Entries are aggregates, so a known key is updated
 * (count, last seen), never duplicated. Bounded: the oldest by last seen go first beyond `limit`.
 * `clearedAt` (ms): entries not seen since are hidden — clearing the view never deletes Docker's log.
 */
export function mergeActivity(prev, snapshot, { limit = 500, clearedAt = 0 } = {}) {
  const map = new Map((prev ?? []).map(e => [e.key, e]));
  for (const e of snapshot.entries) {
    const old = map.get(e.key);
    map.set(e.key, { ...e, delta: old ? Math.max(0, e.count - old.count) : null });
  }
  const t = e => Date.parse(e.lastSeen ?? "") || 0;
  return [...map.values()].filter(e => !clearedAt || t(e) > clearedAt).sort((a, b) => t(b) - t(a)).slice(0, limit);
}

/** Filters for the activity view. f = {sandbox, result: "all"|"allowed"|"blocked", query} */
export function filterActivity(entries, f = {}) {
  const q = String(f.query ?? "").trim().toLowerCase();
  return entries.filter(e => (!f.sandbox || e.sandbox === f.sandbox) && (!f.result || f.result === "all" || e.result === f.result) &&
    (!q || e.host.toLowerCase().includes(q) || String(e.rule ?? "").toLowerCase().includes(q)));
}

export const PROXY_LABEL = {
  forward: "forward proxy", "forward-bypass": "forward proxy (no credential injection)", transparent: "transparent proxy",
  network: "non-HTTP", "browser-open": "opened in the host browser",
};

// ---- approvals ------------------------------------------------------------------------------

/**
 * `sbx policy approval ls --json`. The table form is documented (APPROVAL, SANDBOX, TITLE, DETAIL,
 * OPTIONS "allow (Allow), dismiss (Dismiss)"). JSON captured live with sbx 0.55: [{id: "network:<base64url>",
 * sandbox_name, title, detail, created_at, options: [{id, label}]}]; other spellings are read too.
 */
export function parseApprovals(text) {
  const d = asJson(text);
  const list = Array.isArray(d) ? d : Array.isArray(d?.approvals) ? d.approvals : Array.isArray(d?.items) ? d.items : [];
  return list.filter(a => a && typeof a === "object").map(a => {
    const opts = Array.isArray(a.options) ? a.options : [];
    return {
      id: String(a.id ?? a.approval_id ?? a.approval ?? ""),
      sandbox: a.sandbox_name ?? a.sandbox ?? a.sandbox_id ?? null,
      title: String(a.title ?? a.destination ?? a.resource ?? ""), detail: String(a.detail ?? a.description ?? a.reason ?? ""),
      kind: a.kind ?? a.type ?? (String(a.id ?? "").split(":")[0] || null), createdAt: a.created_at ?? a.requested_at ?? null,
      options: opts.map(o => (typeof o === "string" ? { id: o, label: o } : { id: String(o.id ?? o.value ?? o.name ?? ""), label: String(o.label ?? o.title ?? o.name ?? o.id ?? "") })).filter(o => /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(o.id)),
    };
  }).filter(a => /^[A-Za-z0-9][\w.:=+/-]{0,255}$/.test(a.id)); // ids are kind:base64url (captured live)
}

export function respondArgv(approval, optionId) {
  if (!approval.options.some(o => o.id === optionId)) throw new Error("not an option this approval offers");
  return ["--no-input", "policy", "approval", "respond", approval.id, "--option", optionId];
}

/** What choosing an option does, in words (only for the two options sbx documents). */
export function optionMeaning(optionId, approval) {
  if (optionId === "allow") return `Adds a rule allowing ${approval.title || "this destination"} (this host and port only) for ${approval.sandbox ?? "the sandbox that asked"}. The blocked request isn't replayed: the agent or tool has to try again.`;
  if (optionId === "dismiss") return "Keeps it blocked. The sandbox asks again the next time it tries.";
  return "An option offered by your policy; sbx applies it as described there.";
}
