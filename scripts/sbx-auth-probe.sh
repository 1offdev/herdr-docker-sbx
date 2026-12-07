#!/usr/bin/env bash
# Generated from mods/docker-sbx/lib/authprobe.js (v2); do not edit by hand.
# Usage (macOS/Linux):  sbx exec -i <sandbox> bash -s < sbx-auth-probe.sh > probe-<step>.txt
# Usage (PowerShell):   Get-Content -Raw sbx-auth-probe.sh | sbx exec -i <sandbox> bash -s > probe-<step>.txt
HDS_NODE_AUTH='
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
'
export HDS_NODE_AUTH
# hds-auth-probe: read-only and redacted (herdr-docker-sbx). Prints no credential or env value.
set -u
LC_ALL=C; export LC_ALL
fp() { sha256sum 2>/dev/null | cut -c1-12; }
o() { printf '%s=%s\n' "$1" "$2"; }
H=${HOME:-/home/agent}
CH=${CODEX_HOME:-$H/.codex}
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
  if [ -n "${HDS_NODE_AUTH:-}" ] && command -v node >/dev/null 2>&1; then node -e "${HDS_NODE_AUTH}" "$CH/auth.json" 2>/dev/null || o auth.parse failed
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
    if [ -z "$v" ]; then line="$line $n:unset"; else line="$line $n:$(printf '%s' "${v#*=}" | fp)"; fi
  done
  E=""
  o "$1" "${line# }"; }
env -0 2>/dev/null | envfp env.reference
chain() { p=$1; s=""; i=0; while [ "$p" -gt 1 ] 2>/dev/null && [ $i -lt 12 ]; do s="$s<$(cat /proc/$p/comm 2>/dev/null)"; p=$(awk '{print $4}' /proc/$p/stat 2>/dev/null || echo 0); i=$((i+1)); done; printf '%s' "${s#<}"; }
for d in /proc/[0-9]*; do
  p=${d#/proc/}; c=$(cat "$d/comm" 2>/dev/null) || continue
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
      ph=${ph:-${hh:-$H}/.codex}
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
