// Read-only, redacted snapshot of the state that decides an agent's sign-in inside a sandbox
// (sign-in investigation). Pure: the script is a constant, run by the panel as
// `sbx exec <name> bash -c <PROBE_SCRIPT>` (and from scripts/sbx-auth-probe.sh,
// generated from this file).
//
// It never prints a credential or an environment value. It prints:
// - file metadata: mtime, size, a 12-hex SHA-256 fingerprint;
// - per token: its shape (jwt, sentinel, opaque), its length and a fingerprint, plus only the
//   iss/exp/iat claims of a JWT;
// - per process (codex, hc), the parent chain by program name and, for a fixed list of
//   variable names (proxy, certificates, CODEX_*, OPENAI_*, SBX_*), "unset" or a fingerprint
//   of the value;
// - counts of 401 / refresh lines in Codex's logs, never the lines themselves.
//
// The fingerprints only show whether two snapshots, or two processes, have the same value.

export const PROBE_VERSION = 2;

const NODE_AUTH = String.raw`
const fs=require("fs"),c=require("crypto");
const out=(k,v)=>console.log(k+"="+v);
let j; try { j=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); } catch { out("auth.parse","invalid-json"); process.exit(0); }
const fp=v=>c.createHash("sha256").update(v).digest("hex").slice(0,12);
function claims(v){ const p=v.split("."); if(p.length!==3) return ""; try { const o=JSON.parse(Buffer.from(p[1],"base64url").toString("utf8")); let s="";
  if(typeof o.iss==="string") s+=" iss="+o.iss.replace(/[^A-Za-z0-9:/._-]/g,"?").slice(0,60);
  for (const k of ["exp","iat"]) if(Number.isFinite(o[k])) s+=" "+k+"="+new Date(o[k]*1000).toISOString();
  return s; } catch { return " claims=unreadable"; } }
function kind(v){ if(v==null) return "unset"; if(typeof v!=="string") v=JSON.stringify(v); if(!v) return "empty";
  const k=/managed-by-proxy|proxy-managed|sentinel|sbx[-_]/i.test(v)?"sentinel":(v.split(".").length===3?"jwt":"opaque");
  return k+" len="+v.length+" fp="+fp(v)+claims(v); }
out("auth.parse","ok");
out("auth.mode", typeof j.auth_mode==="string"? j.auth_mode.replace(/[^A-Za-z0-9_-]/g,"?") : "unset");
out("auth.last_refresh", typeof j.last_refresh==="string"? j.last_refresh.replace(/[^0-9TZ:.+-]/g,"?") : "unset");
out("auth.api_key", kind(j.OPENAI_API_KEY));
const t=j.tokens||{};
for (const k of ["id_token","access_token","refresh_token"]) out("auth."+k, kind(t[k]));
out("auth.account_id", t.account_id? "set fp="+fp(String(t.account_id)) : "unset");
`;

const sh = s => s.raw[0].replaceAll("\u00a7{", "${");

export const PROBE_SCRIPT = sh`# hds-auth-probe: read-only and redacted (herdr-docker-sbx). Prints no credential or env value.
set -u
LC_ALL=C; export LC_ALL
fp() { sha256sum 2>/dev/null | cut -c1-12; }
o() { printf '%s=%s\n' "$1" "$2"; }
H=§{HOME:-/home/agent}
CH=§{CODEX_HOME:-$H/.codex}
o probe "hds-auth-probe v2"
o codex_home "$CH"
o time "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
o uptime_s "$(cut -d' ' -f1 /proc/uptime 2>/dev/null)"
o user "$(id -un 2>/dev/null)"
meta() { # name path
  if [ -f "$2" ]; then o "$1.present" yes; o "$1.mtime" "$(date -u -r "$2" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null)"; o "$1.size" "$(wc -c <"$2" | tr -d ' ')"; o "$1.fp" "$(fp <"$2")"
  else o "$1.present" no; fi; }
meta persistent /etc/sandbox-persistent.sh
[ -f /etc/sandbox-persistent.sh ] && o persistent.exports "$(grep -o 'export [A-Za-z_][A-Za-z0-9_]*' /etc/sandbox-persistent.sh 2>/dev/null | cut -d' ' -f2 | sort -u | tr '\n' ' ')"
meta auth "$CH/auth.json"
if [ -f "$CH/auth.json" ]; then
  if [ -n "§{HDS_NODE_AUTH:-}" ] && command -v node >/dev/null 2>&1; then node -e "§{HDS_NODE_AUTH}" "$CH/auth.json" 2>/dev/null || o auth.parse failed
  else o auth.parse no-node-or-helper; fi
fi
meta config "$CH/config.toml"
if [ -f "$CH/config.toml" ]; then
  grep -E '^[[:space:]]*(\[|model_provider|chatgpt_base_url|openai_base_url|base_url|forced_login_method|forced_chatgpt_workspace_id|cli_auth_credentials_store|preferred_auth_method|wire_api|requires_openai_auth)' "$CH/config.toml" 2>/dev/null \
    | grep -v -i -E 'key|token|secret|password|header' | sed -E 's#//[^/@[:space:]]*@#//<userinfo>@#g' | sed -E 's/^\[projects\..*/[projects.<path>]/' | sort -u | head -40 | while IFS= read -r l; do o config.line "$l"; done
fi
[ -d "$CH/app-server-daemon" ] && o daemon.files "$(ls -1 "$CH/app-server-daemon" 2>/dev/null | head -20 | tr '\n' ' ')"
V='HTTPS_PROXY HTTP_PROXY https_proxy http_proxy ALL_PROXY all_proxy NO_PROXY no_proxy SSL_CERT_FILE SSL_CERT_DIR NODE_EXTRA_CA_CERTS NODE_USE_ENV_PROXY REQUESTS_CA_BUNDLE CURL_CA_BUNDLE PROXY_CA_CERT_B64 JAVA_TOOL_OPTIONS CODEX_HOME CODEX_CA_CERTIFICATE BASH_ENV CLAUDE_ENV_FILE HOME'
envfp() { # NUL-separated environment on stdin; prints name:fingerprint pairs, never values
  E=$(tr '\0' '\n' 2>/dev/null)
  names="$V $(printf '%s\n' "$E" | cut -d= -f1 | grep -E '^(SBX_|OPENAI_|CODEX_|CHATGPT_|ANTHROPIC_)' | sort -u | tr '\n' ' ')"
  line=""
  for n in $names; do
    v=$(printf '%s\n' "$E" | grep -m1 "^$n=")
    if [ -z "$v" ]; then line="$line $n:unset"; else line="$line $n:$(printf '%s' "§{v#*=}" | fp)"; fi
  done
  E=""
  o "$1" "§{line# }"; }
env -0 2>/dev/null | envfp env.reference
chain() { p=$1; s=""; i=0; while [ "$p" -gt 1 ] 2>/dev/null && [ $i -lt 12 ]; do s="$s<$(cat /proc/$p/comm 2>/dev/null)"; p=$(awk '{print $4}' /proc/$p/stat 2>/dev/null || echo 0); i=$((i+1)); done; printf '%s' "§{s#<}"; }
for d in /proc/[0-9]*; do
  p=§{d#/proc/}; c=$(cat "$d/comm" 2>/dev/null) || continue
  case "$c" in
    codex|codex-*|hc|herdr-core|node|bash|sh) ;;
    *) continue ;;
  esac
  a=$(tr '\0' ' ' <"$d/cmdline" 2>/dev/null | cut -c1-400)
  case "$c" in
    node|bash|sh) case "$a" in *codex*) ;; *) continue ;; esac ;;
  esac
  case "$a" in *hds-auth-probe*) continue ;; esac
  args=$(printf '%s' "$a" | tr ' ' '\n' | sed -E 's/=.*/=<v>/; s/^(.{48}).+/\1…/' | head -8 | tr '\n' ' ')
  o "proc.$p" "comm=$c age_s=$(ps -o etimes= -p "$p" 2>/dev/null | tr -d ' ') chain=$(chain "$p") args=$args"
  if [ -r "$d/environ" ] && tr -d "\0" <"$d/environ" >/dev/null 2>&1; then
    envfp "proc.$p.env" <"$d/environ"
    case "$c" in hc|herdr-core|bash|sh) ;; *)
      ph=$(tr '\0' '\n' <"$d/environ" | sed -n 's/^CODEX_HOME=//p' | head -n 1); hh=$(tr '\0' '\n' <"$d/environ" | sed -n 's/^HOME=//p' | head -n 1)
      ph=§{ph:-§{hh:-$H}/.codex}
      o "proc.$p.codex_home" "path=$ph same=$([ "$ph" = "$CH" ] && echo yes || echo no) auth=$([ -f "$ph/auth.json" ] && fp <"$ph/auth.json" || echo absent) config=$([ -f "$ph/config.toml" ] && fp <"$ph/config.toml" || echo absent)" ;;
    esac
  else o "proc.$p.env" unreadable; fi
done
for f in "$CH"/log/*.log "$CH"/app-server-daemon/*.log; do
  [ -f "$f" ] || continue
  o "log.$(basename "$f")" "lines=$(wc -l <"$f" | tr -d ' ') http401=$(grep -c -E '401|Unauthorized' "$f") refresh=$(grep -c -i 'refresh' "$f") refresh_failed=$(grep -c -E 'Failed to refresh token|refresh_token_(reused|expired|invalidated)|could not be refreshed' "$f") mtime=$(date -u -r "$f" +%Y-%m-%dT%H:%M:%SZ)"
done
[ -x "$H/.local/bin/hc" ] && o herdr.core "$("$H/.local/bin/hc" --version 2>/dev/null | head -1)"
o probe.end ok
`;

// The node helper travels in an environment variable so the bash script stays one argv item.
export const probeArgv = name => ["exec", "-e", `HDS_NODE_AUTH=${NODE_AUTH}`, name, "bash", "-c", PROBE_SCRIPT];

// A standalone script: `sbx exec -i <name> bash -s < sbx-auth-probe.sh`.
export function standaloneProbe() {
  const helper = NODE_AUTH.replace(/'/g, `'\\''`);
  return `#!/usr/bin/env bash\n# Generated from mods/docker-sbx/lib/authprobe.js (v${PROBE_VERSION}); do not edit by hand.\n` +
    `# Usage (macOS/Linux):  sbx exec -i <sandbox> bash -s < sbx-auth-probe.sh > probe-<step>.txt\n` +
    `# Usage (PowerShell):   Get-Content -Raw sbx-auth-probe.sh | sbx exec -i <sandbox> bash -s > probe-<step>.txt\n` +
    `HDS_NODE_AUTH='${helper}'\nexport HDS_NODE_AUTH\n` + PROBE_SCRIPT;
}

// Parse `key=value` lines. Repeated keys (config.line) collect into arrays.
export function parseProbe(text) {
  const r = { config: [], procs: {}, logs: {} };
  for (const raw of String(text || "").split(/\r?\n/)) {
    const i = raw.indexOf("=");
    if (i <= 0) continue;
    const k = raw.slice(0, i), v = raw.slice(i + 1);
    if (k === "config.line") r.config.push(v);
    else if (/^proc\.\d+\.env$/.test(k)) (r.procs[k.split(".")[1]] ??= {}).env = parseEnv(v);
    else if (/^proc\.\d+$/.test(k)) (r.procs[k.split(".")[1]] ??= {}).info = parseInfo(v);
    else if (/^proc\.\d+\.codex_home$/.test(k)) (r.procs[k.split(".")[1]] ??= {}).home = parseInfo(v);
    else if (k.startsWith("log.")) r.logs[k.slice(4)] = parseInfo(v);
    else if (k === "env.reference") r.reference = parseEnv(v);
    else r[k] = v;
  }
  r.complete = r["probe.end"] === "ok";
  return r;
}

function parseEnv(v) {
  if (v === "unreadable") return null;
  const m = {};
  for (const part of v.split(" ").filter(Boolean)) { const j = part.lastIndexOf(":"); if (j > 0) m[part.slice(0, j)] = part.slice(j + 1); }
  return m;
}
function parseInfo(v) {
  const m = {};
  const re = /(\w+)=(.*?)(?= \w+=|$)/g;
  let x; while ((x = re.exec(v))) m[x[1]] = x[2].trim();
  return m;
}

// The variables Docker's exec sessions carry for the proxy and certificates, plus agent homes.
// (0.2.2: the six that differed in testing, and the rest of what sbx 0.55 sets.)
export const ENV_KEYS = ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy",
  "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS", "NODE_USE_ENV_PROXY", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE",
  "PROXY_CA_CERT_B64", "JAVA_TOOL_OPTIONS", "CODEX_HOME", "BASH_ENV", "CLAUDE_ENV_FILE"];
const isKey = n => ENV_KEYS.includes(n) || /^(SBX_|CODEX_|OPENAI_|ANTHROPIC_)/.test(n);

// Variables that legitimately differ between processes: a difference in them is reported but never
// counted as a missing Docker environment (0.3.0).
// CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED is Codex's own, undocumented per-process switch
// that forces its app-server's Remote Control (connections from ChatGPT's apps) off. Codex and the
// tools that launch it set it per process; it is not part of the proxy, certificates or sign-in.
// Only this exact name is classified; other CODEX_INTERNAL_* names still count.
export const PROCESS_SPECIFIC = Object.freeze({
  CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED: "Codex's per-process Remote Control switch, set by whatever started that Codex; unrelated to the proxy, certificates or sign-in",
});

/** Compare two fingerprint maps: { missing, differs, extra, match, specific } over the proxy/certificate/agent
 *  names. `specific`: process-specific names that differ (not counted as a mismatch). */
export function compareEnv(env, base) {
  const out = { missing: [], differs: [], extra: [], match: 0, specific: [] };
  const names = [...new Set([...Object.keys(env ?? {}), ...Object.keys(base ?? {})])].filter(isKey).sort();
  for (const n of names) {
    const a = env?.[n] ?? "unset", b = base?.[n] ?? "unset";
    if (a !== b && PROCESS_SPECIFIC[n]) out.specific.push(n);
    else if (a === b) { if (a !== "unset") out.match++; }
    else if (a === "unset") out.missing.push(n);
    else if (b === "unset") out.extra.push(n);
    else out.differs.push(n);
  }
  return out;
}
const diffText = d => [d.missing.length && `missing ${d.missing.join(", ")}`, d.differs.length && `different ${d.differs.join(", ")}`, d.extra.length && `extra ${d.extra.join(", ")}`].filter(Boolean).join("; ");
const differs = d => d.missing.length + d.differs.length + d.extra.length > 0;
const isCodex = p => /^codex/.test(p?.info?.comm || "") || /(^|[\s/])codex(\s|$)/.test(p?.info?.args || "");
export const launchedBy = p => {
  const ch = p?.info?.chain || "";
  if (/(^|<)(hc|herdr-core)(<|$)/.test(ch)) return "herdr";
  return "docker";
};

// Findings from one snapshot, and from a comparison with an earlier one of the same sandbox.
// Each finding: { level: "info" | "warn", key, text }. Wording stays factual: a difference is
// evidence for the investigation, not a diagnosis.
export function assessProbe(cur, prev = null) {
  const f = [];
  if (!cur?.complete) f.push({ level: "warn", key: "incomplete", text: "The check didn't finish; the sandbox may be busy or not running." });
  if (cur?.["auth.present"] === "no") f.push({ level: "info", key: "no-auth-file", text: "No Codex sign-in file in the sandbox (~/.codex/auth.json). Docker writes it when the sandbox starts with Codex signed in." });
  for (const k of ["id_token", "access_token", "refresh_token"]) {
    const v = cur?.[`auth.${k}`];
    if (v && /^(jwt|opaque)\b/.test(v) && /^sentinel\b/.test(prev?.[`auth.${k}`] || "")) f.push({ level: "warn", key: `token-shape-${k}`, text: `The ${k.replace("_", " ")} in ~/.codex/auth.json no longer has the shape Docker gave it at the earlier check.` });
  }
  const ref = cur?.reference;
  const procs = Object.entries(cur?.procs || {});
  // Baseline: a working native (Docker-launched) Codex when one runs, else Docker's exec session.
  const native = procs.find(([, p]) => isCodex(p) && p.env && launchedBy(p) === "docker");
  const base = native ? { env: native[1].env, label: `the Codex Docker started (process ${native[0]})` } : ref ? { env: ref, label: "Docker's exec session" } : null;
  // The Core serving Herdr terminals now, and whether it carries Docker's environment.
  const core = procs.find(([, p]) => p.info?.comm === "herdr-core" && /(^|\s)serve(\s|$)/.test(p.info?.args || "") && p.env);
  const coreOk = !!(core && (ref ?? base?.env) && !differs(compareEnv(core[1].env, ref ?? base.env)));
  for (const [pid, p] of procs) {
    if (!p.env || !base) continue;
    if (isCodex(p)) {
      // The native baseline itself is compared with Docker's exec session.
      const against = native && pid === native[0] ? (ref ? { env: ref, label: "Docker's exec session" } : null) : base;
      if (!against) continue;
      const d = compareEnv(p.env, against.env);
      const by = launchedBy(p) === "herdr" ? "Herdr Core" : "Docker";
      if (differs(d) && launchedBy(p) === "herdr" && coreOk && +p.info?.age_s > +core[1].info?.age_s) {
        // Started before the current Core got Docker's environment: the agent kept the old one.
        f.push({ level: "warn", key: `stale-${pid}`, text: `Codex process ${pid} (started by Herdr Core ${p.info.age_s} s ago) is older than the current Herdr Core (${core[1].info.age_s} s), which already has Docker's environment; the process still runs with its old one (${diffText(d)}). No repair needed: end that agent and start a new one.`, env: d });
      } else if (differs(d)) f.push({ level: "warn", key: `env-${pid}`, text: `Codex process ${pid} (started by ${by}) vs ${against.label}: ${diffText(d)}; ${d.match} match.`, env: d });
      else f.push({ level: "info", key: `env-${pid}`, text: `Codex process ${pid} (started by ${by}) has the same proxy and certificate environment as ${against.label} (${d.match} variables).` });
      if (d.specific.length) f.push({ level: "info", key: `specific-${pid}`, text: `Expected difference in Codex process ${pid}: ${d.specific.map(n => `${n} (${PROCESS_SPECIFIC[n]})`).join("; ")}.` });
      if (p.home?.same === "no") f.push({ level: "warn", key: `home-${pid}`, text: `Codex process ${pid} reads its sign-in and settings from a different folder (${p.home.path}; sign-in file ${p.home.auth === "absent" ? "absent" : "present"}) than Docker's session.` });
    } else if (p.info?.comm === "herdr-core" && /(^|\s)serve(\s|$)/.test(p.info?.args || "")) {
      const d = compareEnv(p.env, ref ?? base.env);
      f.push(differs(d)
        ? { level: "warn", key: `core-${pid}`, text: `Herdr Core (process ${pid}) runs without Docker's environment (${diffText(d)}); new Herdr terminals inherit that. "Use Docker's environment in Herdr" fixes it for new terminals.`, env: d }
        : { level: "info", key: `core-${pid}`, text: `Herdr Core (process ${pid}) uses Docker's environment (${d.match} variables match); new Herdr terminals inherit it.` });
    }
  }
  const codex = Object.entries(cur?.procs || {}).filter(([, p]) => isCodex(p));
  if (codex.length) f.push({ level: "info", key: "codex-procs", text: `Codex processes: ${codex.map(([pid, p]) => `${pid} (${launchedBy(p)}, ${p.info?.age_s ?? "?"} s)`).join(", ")}.` });
  if (prev?.complete && cur?.complete) {
    if (prev["auth.fp"] && cur["auth.fp"] && prev["auth.fp"] !== cur["auth.fp"]) {
      const changed = ["id_token", "access_token", "refresh_token", "account_id"].filter(k => fpOf(prev[`auth.${k}`]) !== fpOf(cur[`auth.${k}`]));
      f.push({ level: "warn", key: "auth-changed", text: `~/.codex/auth.json changed since ${prev.time}${changed.length ? ` (${changed.join(", ").replace(/_/g, " ")})` : ""}; last refresh ${cur["auth.last_refresh"] || "unknown"}.` });
    }
    if (prev["config.fp"] !== cur["config.fp"]) f.push({ level: "warn", key: "config-changed", text: `~/.codex/config.toml changed since ${prev.time}.` });
    if (prev["persistent.fp"] !== cur["persistent.fp"]) f.push({ level: "info", key: "persistent-changed", text: `/etc/sandbox-persistent.sh changed since ${prev.time}.` });
    const new401 = Object.entries(cur.logs || {}).map(([n, l]) => [n, (+l.http401 || 0) - (+prev.logs?.[n]?.http401 || 0)]).filter(([, d]) => d > 0);
    if (new401.length) f.push({ level: "warn", key: "new-401", text: `New 401/Unauthorized lines in Codex logs since ${prev.time}: ${new401.map(([n, d]) => `${n} +${d}`).join(", ")}.` });
    if (+cur.uptime_s < +prev.uptime_s) f.push({ level: "info", key: "restarted", text: `The sandbox restarted since ${prev.time}.` });
  }
  const failed = Object.entries(cur?.logs || {}).filter(([, l]) => +l.refresh_failed > 0);
  if (failed.length) f.push({ level: "warn", key: "refresh-failed", text: `Codex logs record failed token refreshes: ${failed.map(([n, l]) => `${n} ×${l.refresh_failed}`).join(", ")}.` });
  return f;
}
const fpOf = v => (/fp=([0-9a-f]+)/.exec(v || "") || [])[1] || v || "";

export const ENV_STATE_LABEL = Object.freeze({ healthy: "Environment healthy", mismatched: "Environment mismatched", stale: "Older agent processes", unknown: "Environment unknown" });

/**
 * One verdict from the findings (0.3.0).
 * - env: healthy (every compared process matches Docker's environment), mismatched (the current Core or
 *   a process it started recently lacks it: the repair helps), stale (only processes older than an
 *   already-correct Core differ: no repair, start new agents), unknown (incomplete, or nothing to compare).
 * - signals: sign-in related observations (changed auth file, new 401 lines, failed refreshes).
 * Sign-in itself is never reported as working: the environment matching is necessary, not proof.
 * → { env, signals: [finding], fix: "prepare-env" | "restart" | null, level, summary, details: [line] }
 */
export function summarizeProbe(cur, findings) {
  const warn = findings.filter(f => f.level === "warn");
  const compared = findings.filter(f => /^(core|env|stale)-/.test(f.key));
  const mismatched = warn.filter(f => /^(core|env|home)-/.test(f.key));
  const stale = warn.filter(f => /^stale-/.test(f.key));
  const signals = warn.filter(f => !/^(core|env|home|stale)-/.test(f.key) && f.key !== "incomplete");
  const env = !cur?.complete || !compared.length ? "unknown" : mismatched.length ? "mismatched" : stale.length ? "stale" : "healthy";
  const fix = env === "mismatched" ? "prepare-env" : signals.length ? "restart" : null;
  const summary = {
    healthy: "Herdr Core and the Codex processes found have Docker's proxy and certificate environment. That is required for sign-in but doesn't prove it: a prompt that succeeds does.",
    mismatched: "Herdr Core, or an agent it started, lacks part of Docker's environment. \"Use Docker's environment in Herdr\" fixes it for new Herdr terminals without restarting the sandbox; then start agents again.",
    stale: "Herdr Core already has Docker's environment; only agents started before it differ. No repair needed: end those agents and start new ones.",
    unknown: !cur?.complete ? "The check didn't finish; the sandbox may be busy or stopped." : "Nothing to compare yet: no Herdr Core or Codex process runs in the sandbox. Start an agent from Herdr, then check again.",
  }[env];
  const level = env === "mismatched" || signals.length ? "warning" : env === "unknown" ? "info" : env === "stale" ? "warning" : "info";
  return { env, signals, fix, level, summary, details: findings.map(f => `${f.level === "warn" ? "!" : "·"} ${f.text}`) };
}

// The summary kept in localStorage and put in the copied report: the parsed snapshot itself is
// already redacted (no values), so it is stored as is, minus the per-process argument text.
export function compactProbe(p) {
  const procs = Object.fromEntries(Object.entries(p.procs || {}).map(([k, v]) => [k, { info: { comm: v.info?.comm, chain: v.info?.chain, age_s: v.info?.age_s }, env: v.env }]));
  return { ...p, procs };
}
