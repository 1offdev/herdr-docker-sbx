// Herdr Core inside a sandbox must run with Docker's environment.
// Pure: no "herdr" import.
//
// Evidence:
// - Docker gives exec sessions (its own agent launch, `sbx exec`) a container environment.
//   Its proxy and certificate variables (HTTP(S)_PROXY, http(s)_proxy, SSL_CERT_FILE, ...)
//   route the agent's requests through the sandbox proxy that swaps in real credentials.
// - Herdr Core is started over SSH. SSH logins get /etc/environment and the login profile,
//   not that container environment.
// - A controlled check showed Herdr-launched Codex with different HTTPS_PROXY, HTTP_PROXY,
//   https_proxy, http_proxy, SSL_CERT_FILE and CODEX_HOME, while a native Codex in the same
//   sandbox matched Docker's session and authenticated.
//
// The fix combines two documented mechanisms; the mod never sees, stores or sends any value:
// - Docker's `sbx exec` runs a command in the sandbox with the sandbox's current environment.
// - Herdr Core's `hc server restart --fresh` gives new terminals the calling shell's environment.
//   Running programs stay alive.
//
// So `sbx exec <sandbox> bash -c ENV_SCRIPT hds-env refresh` compares the running core's
// environment with Docker's current one, and restarts the core with --fresh only when they
// differ. It prints variable names and counts, never values.

export const ENV_SCRIPT_VERSION = 1;
const sh = s => s.raw[0].replaceAll("§{", "${");

// Variables whose difference decides a refresh. Anything else that differs is only reported:
// that keeps a harmless difference (say PATH order) from restarting the core on every launch.
export const KEY_PATTERN = "^(HTTPS?_PROXY|https?_proxy|ALL_PROXY|all_proxy|NO_PROXY|no_proxy|SSL_CERT_FILE|SSL_CERT_DIR|NODE_EXTRA_CA_CERTS|NODE_USE_ENV_PROXY|REQUESTS_CA_BUNDLE|CURL_CA_BUNDLE|PROXY_CA_CERT_B64|JAVA_TOOL_OPTIONS|BASH_ENV|CLAUDE_ENV_FILE|CODEX_[A-Z0-9_]*|SBX_[A-Z0-9_]*|OPENAI_[A-Z0-9_]*|ANTHROPIC_[A-Z0-9_]*)$";
// Session-specific or Herdr-owned names, never compared.
export const IGNORE_PATTERN = "^(PWD|OLDPWD|SHLVL|_|TERM|COLORTERM|TERM_PROGRAM|TERM_PROGRAM_VERSION|XTVERSION|HOSTNAME|LS_COLORS|MAIL|LC_ALL|LANG|LANGUAGE|SHELL|USER|LOGNAME|MOTD_SHOWN|DBUS_SESSION_BUS_ADDRESS|HC_[A-Z0-9_]*|XDG_[A-Z0-9_]*|SSH_[A-Z0-9_]*|HDS_[A-Z0-9_]*|BASH_FUNC_.*)$";

export const ENV_SCRIPT = sh`# hds-env v1 (herdr-docker-sbx). Compares Herdr Core's environment with this Docker exec
# session's. In refresh mode it asks the core to use this environment for new terminals
# (hc server restart --fresh; running programs keep theirs). Prints names and counts, never values.
set -u
LC_ALL=C; export LC_ALL
mode=§{1:-check}
o() { printf '%s=%s\n' "$1" "$2"; }
KEY='@KEY@'
IGN='@IGN@'
want=§{HC_SESSION:-}
findcore() {
  for d in /proc/[0-9]*; do
    [ "$(cat "$d/comm" 2>/dev/null)" = herdr-core ] || continue
    [ -O "$d" ] || continue
    case " $(tr '\0' ' ' <"$d/cmdline" 2>/dev/null) " in *" serve "*) ;; *) continue ;; esac
    s=$(tr '\0' '\n' <"$d/environ" 2>/dev/null | sed -n 's/^HC_SESSION=//p' | head -n 1)
    [ "$s" = "$want" ] || continue
    printf '%s\n' "§{d#/proc/}"; return 0
  done
  return 1; }
declare -A C
compare() { # $1: prefix; compares the core's environment with ours; sets need=1 on a key difference
  local p=$1 core n missing="" differs="" extra="" other="" match=0 kv
  need=0
  core=$(findcore) || { o "$p.core" none; return 1; }
  o "$p.core" "$core"
  C=()
  while IFS= read -r -d '' kv; do C["§{kv%%=*}"]="§{kv#*=}"; done < "/proc/$core/environ"
  for n in $(compgen -e); do
    [[ $n =~ $IGN ]] && continue
    if [[ -v C[$n] ]]; then
      if [ "§{C[$n]}" = "§{!n}" ]; then match=$((match+1)); continue; fi
      if [[ $n =~ $KEY ]]; then differs="$differs $n"; need=1; else other="$other $n"; fi
    else
      if [[ $n =~ $KEY ]]; then missing="$missing $n"; need=1; else other="$other $n"; fi
    fi
  done
  for n in "§{!C[@]}"; do
    [[ $n =~ $KEY ]] || continue
    [ -n "§{!n+x}" ] || { extra="$extra $n"; need=1; }
  done
  o "$p.match" "$match"
  o "$p.missing" "§{missing# }"
  o "$p.differs" "§{differs# }"
  o "$p.extra" "§{extra# }"
  o "$p.other" "§{other# }"
  o "$p.state" "$([ $need = 0 ] && echo docker || echo login)"
  return 0; }
o hds_env 1
o mode "$mode"
o user "$(id -un 2>/dev/null)"
if ! compare before; then o result no-core; o end ok; exit 0; fi
if [ "$need" = 0 ] || [ "$mode" != refresh ]; then o result "$([ "$need" = 0 ] && echo ok || echo differs)"; o end ok; exit 0; fi
core=$(findcore)
HC=""
for c in "$(dirname "$(readlink "/proc/$core/exe" 2>/dev/null)")/hc" "$HOME/.local/bin/hc" "$(command -v hc 2>/dev/null)"; do
  [ -n "$c" ] && [ -x "$c" ] && { HC=$c; break; }
done
[ -n "$HC" ] || { o result no-hc; o end ok; exit 0; }
# Find the same core: its runtime directory, if this session has none.
if [ -z "§{XDG_RUNTIME_DIR:-}" ] && [[ -v C[XDG_RUNTIME_DIR] ]]; then export XDG_RUNTIME_DIR="§{C[XDG_RUNTIME_DIR]}"; fi
unset HC_TERMINAL_ID HC_TERMINAL_SOCKET HC_SCOPE
if out=$("$HC" server restart --fresh --json 2>&1 </dev/null); then
  o refresh ok
else
  o refresh "failed: $(printf '%s' "$out" | head -n 1 | tr -cd '[:alnum:] .,:;()_-' | cut -c1-160)"
fi
i=0; while [ $i -lt 10 ]; do findcore >/dev/null && break; sleep 0.5; i=$((i+1)); done
compare after || true
o result "$([ "§{need:-1}" = 0 ] && echo refreshed || echo still-differs)"
o end ok
`.replace("@KEY@", KEY_PATTERN).replace("@IGN@", IGNORE_PATTERN);

/** sbx argv. Only for a running sandbox: `sbx exec` starts a stopped one. */
export const envArgv = (name, mode = "refresh") => ["exec", name, "bash", "-c", ENV_SCRIPT, "hds-env", mode === "check" ? "check" : "refresh"];

const names = v => String(v ?? "").split(/\s+/).filter(Boolean);
export function parseEnvCheck(text) {
  const r = {};
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const i = raw.indexOf("=");
    if (i > 0) r[raw.slice(0, i)] = raw.slice(i + 1);
  }
  const side = p => r[`${p}.core`] === undefined ? null : r[`${p}.core`] === "none" ? { core: null } : {
    core: +r[`${p}.core`], state: r[`${p}.state`], match: +r[`${p}.match`] || 0,
    missing: names(r[`${p}.missing`]), differs: names(r[`${p}.differs`]), extra: names(r[`${p}.extra`]), other: names(r[`${p}.other`]),
  };
  return { complete: r.end === "ok", result: r.result ?? null, refresh: r.refresh ?? null, user: r.user ?? null, before: side("before"), after: side("after") };
}

const list = a => a.length > 6 ? `${a.slice(0, 6).join(", ")} and ${a.length - 6} more` : a.join(", ");
export function describeDiff(s) {
  if (!s?.core) return "no Herdr Core running";
  const parts = [];
  if (s.missing.length) parts.push(`missing ${list(s.missing)}`);
  if (s.differs.length) parts.push(`different ${list(s.differs)}`);
  if (s.extra.length) parts.push(`set only in Herdr: ${list(s.extra)}`);
  return parts.length ? parts.join("; ") : "matches";
}

/**
 * Outcome for the panel. { ok, changed, level, text, detail }:
 *  ok      — new Herdr terminals in the sandbox get Docker's environment (or there is nothing to do)
 *  changed — the core was restarted with --fresh just now
 */
export function envOutcome(name, x, parsed = parseEnvCheck(x?.stdout)) {
  if (!x || x.code !== 0 || !parsed.complete) {
    return { ok: false, changed: false, level: "warning", text: `Couldn't check Herdr's environment in ${name}${x?.code ? ` (exit ${x.code})` : ""}. Agents opened through Herdr may fail to sign in (HTTP 401); Open with sbx run uses Docker's launcher instead.` };
  }
  const b = parsed.before, a = parsed.after;
  switch (parsed.result) {
    case "ok": return { ok: true, changed: false, level: "info", text: "", detail: `Herdr Core ${b.core} already uses Docker's environment (${b.match} variables match).` };
    case "no-core": return { ok: true, changed: false, level: "info", text: "", detail: "No Herdr Core runs in the sandbox yet." };
    case "refreshed": return { ok: true, changed: true, level: "info", text: `Herdr in ${name} now uses Docker's environment for new terminals (it was ${describeDiff(b)}). Running programs keep theirs.`, detail: `core ${b.core} → ${a?.core}` };
    case "differs": return { ok: false, changed: false, level: "warning", text: `Herdr in ${name} runs without Docker's environment (${describeDiff(b)}).` };
    case "no-hc": return { ok: false, changed: false, level: "warning", text: `Herdr in ${name} runs without Docker's environment (${describeDiff(b)}), and hc wasn't found in the sandbox to fix it.` };
    default: return { ok: false, changed: false, level: "warning", text: `Herdr in ${name} still runs without Docker's environment (${describeDiff(a ?? b)})${parsed.refresh && parsed.refresh !== "ok" ? `; hc said: ${parsed.refresh.replace(/^failed: ?/, "")}` : ""}. Agents opened through Herdr may fail to sign in (HTTP 401); Open with sbx run uses Docker's launcher instead.` };
  }
}
