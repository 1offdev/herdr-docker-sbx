// Published ports. Pure: no "herdr" import.
//
// sbx 0.55 (docs.docker.com/reference/cli/sbx/port/*, captured live on Linux):
// - `sbx port ls <SANDBOX> --json` → [{host_ip, host_port, sandbox_port, protocol, inactive?}].
//   A stopped sandbox keeps its mappings, listed "inactive"; one whose host port is chosen at
//   binding time has no host_port until then. `port ls` doesn't start a stopped sandbox (verified).
// - `sbx port publish <SANDBOX> [[HOST_IP:]HOST_PORT:]SANDBOX_PORT[/PROTOCOL] --json` →
//   [{action: "published", host_ip, host_port, sandbox_port, protocol}]. Without HOST_IP: loopback.
//   Without HOST_PORT: an ephemeral port. Without PROTOCOL: tcp4. **Publishing on a stopped sandbox
//   starts it**, so the panel only publishes on running sandboxes.
// - A host port already used by a mapping: "error: request[0]: port 127.0.0.1:18080/tcp4 is
//   already published to sandbox port 8080". The exit code differs (0 seen on Linux, 1 on Windows), so the panel reads the output.
// - `sbx port unpublish <SANDBOX> SPEC`: HOST_PORT:SANDBOX_PORT removes one mapping.
// - Mappings made anywhere (sbx run --publish, another tool) are listed and kept; the panel only
//   removes what the person picks.

import { validSandboxName } from "./sbx.js";

export const PROTOCOLS = ["tcp", "tcp4", "tcp6", "udp", "udp4", "udp6"];
const asJson = t => (typeof t === "string" ? (t.trim() ? JSON.parse(t) : null) : t);
const portOk = p => Number.isInteger(p) && p >= 1 && p <= 65535;
const IPV4 = /^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6 = /^[0-9a-f:.]+$/i;

/** Loopback addresses: reachable only from this computer. */
export const isLoopback = ip => !ip || ip === "localhost" || /^127\./.test(ip) || ip === "::1";

/** `sbx port ls <name> --json` → mappings for that sandbox. */
export function parsePorts(text, sandbox) {
  const d = asJson(text);
  const list = Array.isArray(d) ? d : Array.isArray(d?.ports) ? d.ports : [];
  return list.filter(x => x && typeof x === "object").map(x => {
    const hostPort = Number(x.host_port ?? x.hostPort);
    const sandboxPort = Number(x.sandbox_port ?? x.sandboxPort ?? x.port);
    return {
      sandbox, hostIp: typeof x.host_ip === "string" ? x.host_ip : null, hostPort: portOk(hostPort) ? hostPort : null,
      sandboxPort: portOk(sandboxPort) ? sandboxPort : null, protocol: PROTOCOLS.includes(String(x.protocol)) ? String(x.protocol) : "tcp4",
      inactive: x.inactive === true,
    };
  }).filter(m => m.sandboxPort);
}

/** `sbx port publish … --json` output → { ok, published: [mapping], error } (sbx 0.55 may exit 0 on errors). */
export function parsePublish(stdout, stderr, sandbox) {
  const err = /error:\s*(.+)/i.exec(`${stderr ?? ""}\n${stdout ?? ""}`)?.[1]?.trim() ?? null;
  let published = [];
  try { published = parsePorts(stdout, sandbox); } catch { published = []; }
  return { ok: !err && published.length > 0, published, error: err };
}

/**
 * A publish request from the form. o = { sandbox, sandboxPort, hostPort ("" = automatic), hostIp
 * ("" = loopback), protocol ("" = sbx default tcp4) }, existing = every known mapping.
 * → { errors, warnings, external, spec, argv }
 */
export function buildPublish(o, existing = [], { validSandbox = validSandboxName } = {}) {
  const errors = [], warnings = [];
  const sb = String(o.sandbox ?? "");
  if (!validSandbox(sb)) errors.push("Choose a sandbox.");
  const sp = Number(String(o.sandboxPort ?? "").trim());
  if (!portOk(sp)) errors.push("Sandbox port: a number from 1 to 65535.");
  const hpText = String(o.hostPort ?? "").trim();
  const hp = hpText ? Number(hpText) : null;
  if (hpText && !portOk(hp)) errors.push("Host port: a number from 1 to 65535, or empty to let sbx choose one.");
  if (hp !== null && hp < 1024) warnings.push({ text: `Host port ${hp} is below 1024; your system may refuse it without administrator rights.` });
  const ip = String(o.hostIp ?? "").trim();
  if (ip && !(IPV4.test(ip) || (ip.includes(":") && IPV6.test(ip)))) errors.push("Bind address: an IP address (127.0.0.1, ::1, 0.0.0.0 …), or empty for this computer only.");
  if (ip && hp === null) errors.push("A bind address needs a host port.");
  const proto = String(o.protocol ?? "").trim();
  if (proto && !PROTOCOLS.includes(proto)) errors.push("Protocol: tcp, tcp4, tcp6, udp, udp4 or udp6.");
  const external = !!ip && !isLoopback(ip);
  if (external) warnings.push({ external: true, text: ip === "0.0.0.0" || ip === "::" ? `${ip} listens on every network interface: other computers on your networks can reach this service.` : `${ip} isn't loopback: other computers that can reach that address can use this service.` });
  if (hp !== null) {
    const clash = conflicts(existing, hp, ip || null, proto || "tcp4");
    for (const c of clash) errors.push(`Host port ${hp} is already published for ${c.sandbox} (sandbox port ${c.sandboxPort}${c.inactive ? ", kept while it's stopped" : ""}). Choose another, or leave it empty for an automatic one.`);
  }
  const spec = `${ip ? `${ip.includes(":") ? `[${ip}]` : ip}:` : ""}${hp !== null ? `${hp}:` : ""}${sp}${proto ? `/${proto}` : ""}`;
  return { errors, warnings, external, spec, argv: errors.length ? null : ["--no-input", "port", "publish", sb, spec, "--json"] };
}

const fam = p => (/udp/.test(p) ? "udp" : "tcp");
const sameAddr = (a, b) => !a || !b || a === b || (isLoopback(a) && isLoopback(b)) || a === "0.0.0.0" || b === "0.0.0.0" || a === "::" || b === "::";

/** Mappings already using a host port (same transport, overlapping address). */
export function conflicts(existing, hostPort, hostIp = null, protocol = "tcp4") {
  return (existing ?? []).filter(m => m.hostPort === hostPort && fam(m.protocol) === fam(protocol) && sameAddr(m.hostIp, hostIp));
}

/** Removing exactly one mapping. */
export function unpublishArgv(m) {
  if (!validSandboxName(m.sandbox) || !portOk(m.sandboxPort)) throw new Error("not a mapping");
  const ip = m.hostIp && !isLoopback(m.hostIp) ? (m.hostIp.includes(":") ? `[${m.hostIp}]:` : `${m.hostIp}:`) : "";
  const spec = m.hostPort ? `${ip}${m.hostPort}:${m.sandboxPort}/${m.protocol}` : `${m.sandboxPort}/${m.protocol}`;
  return ["--no-input", "port", "unpublish", m.sandbox, spec];
}

/** The address a browser on this computer uses for a mapping (TCP only), or null. */
export function localUrl(m, scheme = "http") {
  if (!m?.hostPort || !portOk(m.hostPort) || fam(m.protocol) !== "tcp" || !["http", "https"].includes(scheme)) return null;
  // Only IP addresses from sbx become URLs (they go to the system browser): anything else, no link.
  if (m.hostIp && !(IPV4.test(m.hostIp) || (m.hostIp.includes(":") && /^[0-9a-f:]+$/i.test(m.hostIp)))) return null;
  const ip = !m.hostIp || m.hostIp === "0.0.0.0" ? "127.0.0.1" : m.hostIp === "::" ? "[::1]" : m.hostIp.includes(":") ? `[${m.hostIp}]` : m.hostIp;
  const def = (scheme === "http" && m.hostPort === 80) || (scheme === "https" && m.hostPort === 443);
  return `${scheme}://${ip}${def ? "" : `:${m.hostPort}`}/`;
}

/** One line per mapping. */
export function describeMapping(m) {
  const host = m.hostPort ? `${m.hostIp ?? "127.0.0.1"}:${m.hostPort}` : `${m.hostIp ?? "127.0.0.1"}:(chosen at start)`;
  return `${host} → ${m.sandbox}:${m.sandboxPort}/${m.protocol}${m.inactive ? " · inactive (sandbox stopped)" : ""}${!isLoopback(m.hostIp) ? " · reachable from other computers" : ""}`;
}
