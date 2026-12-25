// GitHub access and git settings of a sandbox. Pure: no "herdr" import.
//
// How a sandbox signs in to GitHub without holding a token (all observed with sbx 0.55):
// - github.com: Docker's built-in `github` service. Its proxy signs in requests to github.com and
//   api.github.com by itself; inside, GH_TOKEN holds a stand-in. Nothing else to set up.
// - GitHub Enterprise Server: Docker has no service for it, so this uses a custom secret for that
//   host, bound to the Authorization header. The sandbox sends a stand-in and the proxy replaces it.
//   The proxy also looks inside "Basic" headers, which is what git sends, so one secret holding the
//   plain token serves both git and gh. Three things go with it: a network rule for the host, a git
//   credential helper that answers with the stand-in, and a gh login with the stand-in.
// - A secret whose stand-in is itself base64("user:marker") only matches git's header, never gh's.
//   Such secrets (set up by hand) are recognized and shown as "git only".
//
// The token: this file builds no command that contains one. It comes from this computer's gh
// (`gh auth token`, run by sbx), from sbx's own prompt in a terminal, or from a vault reference.

import { validSandboxName } from "./sbx.js";
import { buildRule } from "./policy.js";
import { MASK, redactText } from "./redact.js";

const sh = s => s.raw[0].replaceAll("§{", "${");
export const STANDIN_PREFIX = "sbx-gh-";
/** What Docker puts into GH_TOKEN; its proxy signs in github.com requests whatever they carry. */
export const DOCKER_GH_STANDIN = "gho_sbxproxymanaged000000000000000000000";

// ---- the script inside the sandbox ------------------------------------------------------------

/**
 * bash -c GIT_SCRIPT hds-git MODE FOLDER …
 *   probe  FOLDER STANDIN…          what git and gh are set to. Token variables: only what kind they are.
 *   setup  FOLDER HOST STANDIN SSH  git helper and gh login with the stand-in; SSH: 1, 0 or auto
 *   remove FOLDER HOST              takes those out again
 *   test   FOLDER HOST STANDIN      signs in to HOST with curl, gh and git
 * Values come as arguments, never as part of the script.
 */
export const GIT_SCRIPT = sh`# hds-git v1 (herdr-docker-sbx)
set -u
LC_ALL=C; export LC_ALL GIT_TERMINAL_PROMPT=0 GH_PROMPT_DISABLED=1 GH_NO_UPDATE_NOTIFIER=1
o() { printf '%s=%s\n' "$1" "$(printf '%s' "$2" | tr '\n\r' '  ' | cut -c1-400)"; }
mode=$1; folder=$2; shift 2
cd "$folder" 2>/dev/null || { cd "$HOME" || exit 1; o folder missing; }
o hds_git 1
kind() { # $1 value, rest: known stand-ins
  local v=$1 p; shift
  [[ $v =~ ^gh[a-z]_sbxproxymanaged0+$ ]] && { echo docker; return; }
  for p in "$@"; do [ "$v" = "$p" ] && { echo "standin $p"; return; }; done
  echo set; }
valid() { [[ $1 =~ ^[A-Za-z0-9][A-Za-z0-9.-]*$ ]] && [[ $2 =~ ^[A-Za-z0-9._-]+$ ]]; }
remotes() { git config --get-regexp '^remote\..*\.url$' 2>/dev/null; }
case $mode in
probe)
  o git "$(git --version 2>/dev/null)"
  o gh "$(gh --version 2>/dev/null | head -n 1)"
  for n in GH_TOKEN GITHUB_TOKEN GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN; do
    v=§{!n-}; [ -n "$v" ] && o "token.$n" "$(kind "$v" "$@")"
  done
  for n in GH_HOST GH_REPO GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL; do
    v=§{!n-}; [ -n "$v" ] && o "env.$n" "$v"
  done
  f=§{GH_CONFIG_DIR:-§{XDG_CONFIG_HOME:-$HOME/.config}/gh}/hosts.yml
  if [ -r "$f" ]; then
    h=
    while IFS= read -r l; do
      case $l in
        "    user: "*) o "gh.user.$h" "§{l#    user: }" ;;
        "    oauth_token: "*) o "gh.token.$h" "$(kind "§{l#    oauth_token: }" "$@")" ;;
        [A-Za-z0-9]*:*) h=§{l%%:*}; o "gh.host.$h" yes ;;
      esac
    done < "$f"
  fi
  command -v ssh-add >/dev/null && o ssh.keys "$(ssh-add -l 2>/dev/null | grep -c '^[0-9]')"
  echo config-begin
  git config --list -z --show-scope --show-origin 2>/dev/null | head -c 200000 | tr '\n\0' '\036\n'
  echo; echo config-end ;;
setup)
  h=$1; p=$2; ssh=$3
  valid "$h" "$p" || { o error arguments; exit 0; }
  if [ "$h" != github.com ]; then
    k="credential.https://$h.helper"
    git config --global --unset-all "$k" 2>/dev/null
    # The empty entry stops other helpers for this host; the stand-in is not a secret.
    git config --global --add "$k" "" &&
      git config --global --add "$k" "!f() { test \"\$1\" = get && printf 'username=x-access-token\\npassword=%s\\n' $p; }; f" &&
      o setup.git ok || o setup.git failed
    if command -v gh >/dev/null; then
      if out=$(printf '%s' "$p" | env -u GH_ENTERPRISE_TOKEN -u GITHUB_ENTERPRISE_TOKEN timeout 40 gh auth login --hostname "$h" --git-protocol https --with-token --insecure-storage 2>&1); then o setup.gh ok; else o setup.gh "failed: $(printf '%s' "$out" | head -n 1)"; fi
    else o setup.gh missing; fi
  fi
  if [ "$ssh" = auto ]; then
    ssh=0
    if remotes | grep -qF -e "git@$h:" -e "ssh://git@$h/" && [ "$(ssh-add -l 2>/dev/null | grep -c '^[0-9]')" = 0 ]; then ssh=1; fi
  fi
  if [ "$ssh" = 1 ]; then
    k="url.https://$h/.insteadof"
    git config --global --unset-all "$k" 2>/dev/null
    git config --global --add "$k" "git@$h:" && git config --global --add "$k" "ssh://git@$h/" && o setup.ssh ok || o setup.ssh failed
  fi ;;
remove)
  h=$1; valid "$h" x || { o error arguments; exit 0; }
  git config --global --unset-all "credential.https://$h.helper" 2>/dev/null
  git config --global --unset-all "url.https://$h/.insteadof" 2>/dev/null
  if [ "$h" != github.com ] && command -v gh >/dev/null; then gh auth logout --hostname "$h" >/dev/null 2>&1; fi
  o removed ok ;;
test)
  h=$1; p=$2
  valid "$h" "$p" || { o error arguments; exit 0; }
  api="https://$h/api/v3"; [ "$h" = github.com ] && api=https://api.github.com
  if command -v curl >/dev/null; then
    r=$(curl -sS -m 20 -w '\n%{http_code}' -H "Authorization: token $p" "$api/user" 2>&1)
    c=$(printf '%s\n' "$r" | tail -n 1); o test.api "$c"
    o test.login "$(printf '%s' "$r" | sed -n 's/.*"login": *"\([A-Za-z0-9_-]*\)".*/\1/p' | head -n 1)"
    case $c in
      000) o test.error "$(printf '%s' "$r" | head -n 1)" ;;
      200) o test.basic "$(curl -sS -m 20 -o /dev/null -w '%{http_code}' -u "x-access-token:$p" "$api/user" 2>/dev/null)" ;;
      403) printf '%s' "$r" | grep -q 'sbx policy' && o test.blocked yes ;;
    esac
  fi
  if command -v gh >/dev/null; then timeout 40 gh api user --hostname "$h" --jq .login >/dev/null 2>&1 && o test.gh ok || o test.gh failed; else o test.gh missing; fi
  for r in $(git remote 2>/dev/null); do
    case $(git ls-remote --get-url "$r" 2>/dev/null) in
      "https://$h/"*|"https://"*"@$h/"*) if timeout 25 git ls-remote --heads "$r" >/dev/null 2>&1; then o test.git "ok $r"; else o test.git "failed $r"; fi; break ;;
      "git@$h:"*|"ssh://git@$h/"*) o test.git "ssh $r"; break ;;
    esac
  done ;;
esac
o end ok
`;

/** sbx argv for GIT_SCRIPT. Only for a running sandbox: `sbx exec` starts a stopped one. */
export function gitArgv(name, mode, folder, args = []) {
  if (!validSandboxName(name)) throw new Error("invalid sandbox name");
  return ["--no-input", "exec", name, "bash", "-c", GIT_SCRIPT, "hds-git", mode, folder || "/", ...args.map(String)];
}

// ---- hosts, accounts and stand-ins --------------------------------------------------------------

/** What someone typed or pasted → { host } or { error }. */
export function checkGithubHost(input) {
  let s = String(input ?? "").trim().toLowerCase();
  if (!s) return { error: "Enter the server's host name, for example github.example.com." };
  s = s.replace(/^(?:https?|ssh):\/\//, "").replace(/^[^@/]*@/, "").replace(/\/.*$/, "");
  if (/:\d+$/.test(s)) return { error: "Leave out the port: gh only works with servers on the standard HTTPS port." };
  s = s.replace(/:.*$/, "");
  if (s === "www.github.com" || s === "api.github.com") s = "github.com";
  if (s.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s)) return { error: "Not a host name. Use something like github.example.com." };
  if (/\.ghe\.com$/.test(s)) return { error: "GitHub Enterprise Cloud on ghe.com isn't supported here yet: inside a sandbox, gh would use Docker's github.com stand-in for it." };
  return { host: s };
}

const LOGIN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;

/** `gh auth status --json hosts`, or its text form from an older gh → [{ host, user, active, ok }]. */
export function parseGhAccounts(stdout, stderr = "") {
  const out = [];
  const add = (host, user, active, ok) => { const h = checkGithubHost(host).host; if (h && LOGIN.test(user ?? "") && !out.some(x => x.host === h && x.user === user)) out.push({ host: h, user, active: !!active, ok: ok !== false }); };
  let d = null;
  try { d = JSON.parse(stdout); } catch { /* text form */ }
  if (d && typeof d === "object") {
    for (const [host, list] of Object.entries(d.hosts ?? {})) for (const a of Array.isArray(list) ? list : []) add(a?.host ?? host, a?.login, a?.active, a?.state === undefined || a.state === "success");
  } else {
    for (const l of `${stdout ?? ""}\n${stderr ?? ""}`.split(/\r?\n/)) {
      const m = /Logged in to (\S+) (?:account|as) (\S+)/.exec(l);
      if (m) { add(m[1], m[2], !out.some(x => x.host === m[1])); continue; }
      const act = /- Active account: (true|false)/.exec(l);
      if (act && out.length) out[out.length - 1].active = act[1] === "true";
    }
  }
  const last = x => (x.host === "github.com" ? 0 : 1);
  return out.sort((a, b) => last(a) - last(b) || a.host.localeCompare(b.host) || b.active - a.active);
}

/**
 * The command sbx runs on this computer to get the token. gh by its full path where that needs no
 * quoting: sbx's daemon looks names up in its own PATH, which can find another gh or none.
 */
export function ghTokenCommand({ gh = "gh", host, user = null, platform = "linux" }) {
  if (checkGithubHost(host).host !== host) throw new Error("invalid host");
  if (user !== null && !LOGIN.test(user)) throw new Error("invalid account");
  const plain = platform === "win32" ? /^[A-Za-z]:\\[A-Za-z0-9._\\-]+$/ : /^\/[A-Za-z0-9._/+-]+$/;
  return `${plain.test(gh) ? gh : "gh"} auth token --hostname ${host}${user ? ` --user ${user}` : ""}`;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/** "user:marker" when a stand-in is the base64 of that (a git-only sign-in header), else null. */
export function basicStandin(p) {
  const s = String(p ?? "").replace(/=+$/, "");
  if (s.length < 8 || /[^A-Za-z0-9+/]/.test(s)) return null;
  let out = "", bits = 0, n = 0;
  for (const c of s) { bits = (bits << 6) | B64.indexOf(c); n += 6; if (n >= 8) { n -= 8; out += String.fromCharCode((bits >> n) & 255); bits &= (1 << n) - 1; } }
  const m = /^([A-Za-z0-9._-]+):([\x21-\x7e]+)$/.exec(out);
  return m ? { user: m[1], marker: m[2] } : null;
}

/** Texts that are stand-ins, not secrets: Map(text as it appears inside → the secret's placeholder). */
export function knownStandins(secrets) {
  const m = new Map();
  for (const s of secrets ?? []) {
    if (s.kind !== "custom" || !s.placeholder) continue;
    m.set(s.placeholder, s.placeholder);
    const b = basicStandin(s.placeholder);
    if (b && b.marker.length >= 8) m.set(b.marker, s.placeholder);
  }
  return m;
}

const appliesTo = (s, sandbox) => s.scope !== "sandbox" || s.sandbox === sandbox;
const forHost = (s, host) => (host === "github.com" ? s.kind === "service" && s.service === "github" : s.kind === "custom" && s.hosts.includes(host));
const isGh = s => /\bgh(?:\.exe)?"?\s+auth\s+token\b/.test(s.command ?? "");
const looksGithub = s => s.kind === "custom" && ((s.placeholder ?? "").startsWith(STANDIN_PREFIX) || /^(GH|GITHUB)_(ENTERPRISE_)?TOKEN$/.test(s.env ?? "") || basicStandin(s.placeholder)?.user === "x-access-token" || isGh(s));

/** The secret this panel stored for a host in one scope (so a second setup updates it, not a new one). */
export const ownSecret = (secrets, host, scope, sandbox) => (secrets ?? []).find(s => (host === "github.com" ? forHost(s, host) : forHost(s, host) && (s.placeholder ?? "").startsWith(STANDIN_PREFIX)) && s.scope === scope && (scope === "global" || s.sandbox === sandbox)) ?? null;

// ---- reading the settings -------------------------------------------------------------------------

/** One git setting without anything that could be a secret. standins: knownStandins(). */
export function redactGitEntry(key, value, standins = new Map()) {
  const cleanUrl = s => s.replace(/([a-z][a-z0-9+.-]*:\/\/)([^/@\s]*)@/gi, (_m, proto, info) => {
    const [u, ...rest] = info.split(":");
    const user = /^(git|x-access-token)$/i.test(u) || standins.has(u) ? u : MASK;
    const pass = rest.join(":");
    return `${proto}${user}${rest.length ? `:${standins.has(pass) ? pass : MASK}` : ""}@`;
  });
  const k = cleanUrl(String(key ?? "")), raw = value === null || value === undefined ? null : String(value);
  const last = k.slice(k.lastIndexOf(".") + 1).toLowerCase();
  const standin = [...standins].find(([t]) => (raw ?? "").includes(t) || String(key).includes(t))?.[1] ?? null;
  const done = (v, hidden = false) => ({ key: redactText(k), value: v, hidden, standin });
  if (raw === null) return done(null);
  if (/^(true|false|yes|no|on|off|\d{1,6}|)$/i.test(raw)) return done(raw);
  if (last === "extraheader") {
    const m = /^\s*([A-Za-z0-9-]+)\s*:\s*(?:(basic|bearer|token)\s+)?(.*)$/is.exec(raw);
    if (!m) return done(MASK, true);
    return standins.has(m[3].trim()) ? done(raw) : done(`${m[1]}: ${m[2] ? `${m[2]} ` : ""}${MASK}`, true);
  }
  if (/(pass(word|wd|phrase|code)?|token|secret|api-?key|cookie|bearer)$/.test(last)) return standins.has(raw) ? done(raw) : done(MASK, true);
  if (last === "helper" && raw.startsWith("!") && !/^!\s*(\S*[\\/])?gh(\.exe)?["']?\s+auth\s+git-credential\s*$/.test(raw)) return standin ? done(raw) : done("a shell command (hidden: it may contain a password)", true);
  const v = redactText(cleanUrl(raw));
  return done(v, v !== raw);
}

/** What `git init` writes into every project (and `git remote add`: its usual fetch rule). */
const GIT_INIT = /^core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks)$/i;
/** Settings Docker or `git init` writes itself: not worth showing by default. */
const isRoutine = e => ((e.scope === "local" || e.scope === "worktree") && (GIT_INIT.test(e.key) || (/^remote\..+\.fetch$/i.test(e.key) && /^\+refs\/heads\/\*:refs\/remotes\/[^/]+\/\*$/.test(e.value ?? "")))) || /\.gitconfig_(?:ignore_scope|workspace_ignore)$/.test(e.origin) || /\/\.gitconfig_(?:ignore_scope|workspace_ignore)$/.test(e.value ?? "") ||
  e.key.toLowerCase() === "safe.directory" || (e.key.toLowerCase() === "core.excludesfile" && /\/\.gitignore_(?:template|global)$/.test(e.value ?? "")) || (e.key.toLowerCase() === "core.checkstat" && e.value === "minimal");

export const SCOPE_LABEL = { system: "Sandbox (system)", global: "Sandbox", local: "Project", worktree: "Project (worktree)", command: "Environment" };

/** Output of `probe` → settings without secrets. The raw text isn't kept. */
export function parseGit(text, standins = new Map()) {
  const r = { complete: false, folder: true, git: null, gh: null, tokens: {}, env: {}, ghHosts: {}, sshKeys: null, entries: [] };
  let inConfig = false, buf = [];
  const state = v => (v === "docker" ? { kind: "docker" } : v.startsWith("standin ") ? { kind: "standin", placeholder: v.slice(8) } : { kind: "set" });
  for (const l of String(text ?? "").split("\n")) {
    if (l === "config-begin") { inConfig = true; continue; }
    if (l === "config-end") { inConfig = false; continue; }
    if (inConfig) {
      buf.push(l);
      if (buf.length < 3) continue;
      const [scope, origin, kv] = buf; buf = [];
      const i = kv.indexOf("\x1e");
      const e = redactGitEntry(i < 0 ? kv : kv.slice(0, i), i < 0 ? null : kv.slice(i + 1).replaceAll("\x1e", "\n"), standins);
      const entry = { scope, origin: origin.replace(/^file:/, ""), ...e };
      entry.routine = isRoutine(entry);
      r.entries.push(entry);
      continue;
    }
    const i = l.indexOf("=");
    if (i < 1) continue;
    const k = l.slice(0, i), v = l.slice(i + 1).trim();
    if (k === "end") r.complete = v === "ok";
    else if (k === "folder") r.folder = v !== "missing";
    else if (k === "git") r.git = /(\d+(?:\.\d+)+)/.exec(v)?.[1] ?? null;
    else if (k === "gh") r.gh = /(\d+(?:\.\d+)+)/.exec(v)?.[1] ?? null;
    else if (k === "ssh.keys") r.sshKeys = Number(v) || 0;
    else if (k.startsWith("token.")) r.tokens[k.slice(6)] = state(v);
    else if (k.startsWith("env.")) r.env[k.slice(4)] = redactText(v);
    else if (k.startsWith("gh.")) {
      const [, f, host] = /^gh\.(host|user|token)\.(.+)$/.exec(k) ?? [];
      if (!host) continue;
      const h = (r.ghHosts[host] ??= { user: null, token: null });
      if (f === "user") h.user = LOGIN.test(v) ? v : null;
      if (f === "token") h.token = state(v);
    }
  }
  return r;
}

/** key=value results of setup, remove and test. */
export function parseGitResult(text) {
  const r = {};
  for (const l of String(text ?? "").split("\n")) { const i = l.indexOf("="); if (i > 0) r[l.slice(0, i)] = l.slice(i + 1).trim(); }
  return { ...r, complete: r.end === "ok" && !r.error };
}

const lastOf = (git, key) => [...(git?.entries ?? [])].reverse().find(e => e.key.toLowerCase() === key && e.value) ?? null;

/** The name and email commits get in the project folder, and where each comes from. */
export function identityOf(git) {
  const pick = (key, env) => {
    if (git?.env?.[env]) return { value: git.env[env], from: env };
    const e = lastOf(git, key);
    return e ? { value: e.value, from: SCOPE_LABEL[e.scope] ?? e.scope, project: e.scope === "local" || e.scope === "worktree" } : null;
  };
  return { name: pick("user.name", "GIT_AUTHOR_NAME"), email: pick("user.email", "GIT_AUTHOR_EMAIL") };
}

/** GitHub-like remotes of the project: [{ remote, host, ssh }]. */
export function projectRemotes(git) {
  const out = [];
  for (const e of git?.entries ?? []) {
    const m = /^remote\.(.+)\.url$/i.exec(e.key), v = e.value ?? "";
    if (!m) continue;
    const h = /^https:\/\/(?:[^/@]*@)?([^/:]+)\//i.exec(v)?.[1], s = /^(?:ssh:\/\/)?git@([^/:]+)[:/]/i.exec(v)?.[1];
    if (h || s) out.push({ remote: m[1], host: (h ?? s).toLowerCase(), ssh: !h });
  }
  return out;
}

/** How git inside the sandbox signs in to a host: { how, placeholder } or null. */
function gitSignIn(git, host) {
  const es = git?.entries ?? [];
  const helpers = es.filter(e => e.key.toLowerCase() === `credential.https://${host}.helper` && e.value);
  const helper = helpers[helpers.length - 1];
  if (helper?.standin) return { how: "helper", placeholder: helper.standin };
  if (helper && /auth\s+git-credential/.test(helper.value) && git.ghHosts[host]) return { how: "gh", placeholder: git.ghHosts[host].token?.placeholder ?? null };
  const header = es.find(e => /^http\.https:\/\/.*\.extraheader$/i.test(e.key) && [`http.https://${host}.extraheader`, `http.https://${host}/.extraheader`].includes(e.key.toLowerCase()) && /^authorization/i.test(e.value ?? ""));
  if (header) return { how: "header", placeholder: header.standin };
  const url = es.find(e => /^(remote\..+\.url|url\..+\.insteadof)$/i.test(e.key) && e.standin && `${e.key} ${e.value}`.includes(`@${host}`));
  if (url) return { how: "address", placeholder: url.standin };
  const any = helper ?? [...es].reverse().find(e => e.key.toLowerCase() === "credential.helper" && e.value);
  return any ? { how: "other", placeholder: any.standin ?? null } : null;
}

/** Hosts worth a line: github.com, then every host with a GitHub secret, gh login or git sign-in. */
export function githubHosts({ secrets = [], sandbox, git = null }) {
  const hosts = new Set();
  for (const s of secrets) if (appliesTo(s, sandbox) && looksGithub(s)) for (const h of s.hosts) if (!h.includes("*")) hosts.add(h);
  for (const h of Object.keys(git?.ghHosts ?? {})) hosts.add(h);
  for (const r of projectRemotes(git)) if (/(^|[.-])(github|ghe)([.-]|$)/.test(r.host)) hosts.add(r.host);
  hosts.delete("github.com");
  return ["github.com", ...[...hosts].sort()];
}

/**
 * One host's state for the panel. allowed: true, false or null (unknown); git: parseGit() or null
 * (stopped or not read); refused: the server's last answer to a test was 401. → { host, level, title, lines, secrets, needs: [...], canFinish, standin }
 */
export function hostAccess({ host, sandbox, secrets = [], git = null, allowed = null, refused = false }) {
  const lines = [], needs = [];
  const mine = secrets.filter(s => appliesTo(s, sandbox) && forHost(s, host));
  // The sandbox's own secret wins over a global one.
  mine.sort((a, b) => (a.scope === "sandbox" ? 0 : 1) - (b.scope === "sandbox" ? 0 : 1));
  const forBoth = mine.filter(s => s.kind === "service" || !basicStandin(s.placeholder));
  const from = s => (isGh(s) ? "from this computer's GitHub CLI" : s.source === "command" ? "from a command on this computer" : /^ref/.test(s.source ?? "") ? "from a vault reference" : s.kind === "custom" ? "stored in Docker Sandboxes" : "kept by Docker Sandboxes");
  for (const s of mine) lines.push(`Token ${from(s)}, for ${s.scope === "sandbox" ? "this sandbox only" : "every sandbox"}${basicStandin(s.placeholder) ? " (works for git, not for gh)" : ""}.`);
  if (allowed === false) needs.push("network");
  const own = forBoth.find(s => (s.placeholder ?? "").startsWith(STANDIN_PREFIX)) ?? forBoth.find(s => s.kind === "custom") ?? null;
  const base = { host, secrets: mine, needs, standin: own?.placeholder ?? null };
  if (refused && mine.length && allowed !== false) return { ...base, level: "error", title: "Token stored, but the server refused it. Set it up again with a valid one.", lines, canFinish: false };
  if (host === "github.com") {
    if (!mine.length) return { ...base, level: "info", title: "No token: public repositories only.", lines, canFinish: false };
    if (allowed === false) lines.push("The network rules block github.com.");
    return { ...base, level: allowed === false ? "warning" : "success", title: allowed === false ? "Token stored, but the network is blocked." : "Token stored; Docker signs in git and gh.", lines, canFinish: allowed === false };
  }
  if (!mine.length) needs.push("secret");
  if (allowed === false) lines.push(`The network rules block ${host}.`);
  if (mine.length && !own) lines.push("To cover gh too, set up access below. This token can stay.");
  let gitOk = null, ghOk = null;
  if (git?.complete) {
    const g = gitSignIn(git, host), known = p => p && mine.some(s => s.placeholder === p);
    gitOk = !!g && (known(g.placeholder) || (g.how === "other" && mine.length > 0));
    if (g && g.placeholder === null && g.how !== "other") lines.push("git inside has a sign-in for this host that isn't one of Docker's stand-ins.");
    else if (g?.placeholder && !known(g.placeholder)) lines.push("git inside sends a stand-in that no stored token belongs to.");
    else if (gitOk) lines.push(g.how === "other" ? "git inside uses another credential helper." : "git inside is set up.");
    if (!gitOk) needs.push("git");
    const h = git.ghHosts[host], envTok = git.tokens.GH_ENTERPRISE_TOKEN ?? git.tokens.GITHUB_ENTERPRISE_TOKEN ?? null;
    ghOk = envTok ? envTok.kind === "standin" && known(envTok.placeholder) : !!h && h.token?.kind === "standin" && known(h.token.placeholder);
    if (ghOk) lines.push(`gh inside is signed in${h?.user && !envTok ? ` as ${h.user}` : " through GH_ENTERPRISE_TOKEN"}.`);
    else if (git.gh && forBoth.length) needs.push("gh");
    else if (h) lines.push("gh inside has a sign-in for this host that no stored token belongs to.");
  }
  const title = !mine.length ? "No token stored for this server." : allowed === false ? "Token stored, but the network is blocked." : gitOk === null ? "Token stored." : gitOk && ghOk ? "git and gh are set up." : gitOk ? "git is set up; gh isn't." : "Token stored; not set up inside the sandbox yet.";
  return { ...base, level: allowed === false || !mine.length || gitOk === false ? "warning" : gitOk === null ? "info" : ghOk || !forBoth.length ? "success" : "warning", title, lines, canFinish: !!own && needs.length > 0 };
}

/** Token variables inside the sandbox, one line each; a value that isn't a stand-in is a warning. */
export function tokenLines(git) {
  return Object.entries(git?.tokens ?? {}).map(([name, s]) => (s.kind === "docker" ? { level: "info", text: `${name}: Docker's stand-in, not a token.` }
    : s.kind === "standin" ? { level: "info", text: `${name}: the stand-in ${s.placeholder}, not a token.` }
      : { level: "warning", text: `${name} holds something that isn't one of Docker's stand-ins (not shown). If it's a real token, every program in the sandbox can read it.` }));
}

// ---- changing them -----------------------------------------------------------------------------------

/**
 * The host-side steps for access to one server. o = { host, sandbox, scope: "sandbox"|"global",
 * source: "gh"|"prompt"|"ref", gh, user, ref, platform }; secrets: parseSecrets().secrets; allowed as above.
 * → { errors, secret: argv, terminal, network: argv|null, replaces, summary: [text] }
 */
export function planAccess(o, { secrets = [], allowed = null, validSandbox = validSandboxName } = {}) {
  const errors = [];
  const c = checkGithubHost(o.host);
  if (c.error) errors.push(c.error);
  if (!(o.sandbox && validSandbox(o.sandbox))) errors.push("Choose the sandbox.");
  const scope = o.scope === "global" ? "global" : "sandbox";
  if (o.source === "ref" && !/^(op:\/\/[^\x00-\x1f]+|arn:aws:secretsmanager:\S+)$/.test(String(o.ref ?? "").trim())) errors.push("Enter a 1Password op:// reference or an AWS Secrets Manager ARN.");
  if (!["gh", "prompt", "ref"].includes(o.source)) errors.push("Choose where the token comes from.");
  if (o.source === "gh" && o.user != null && !LOGIN.test(o.user)) errors.push("Not a GitHub account name.");
  if (errors.length) return { errors };
  const host = c.host, where = scope === "sandbox" ? ["--sandbox", o.sandbox] : [];
  const old = ownSecret(secrets, host, scope, o.sandbox);
  const terminal = o.source === "prompt";
  const command = o.source === "gh" ? ghTokenCommand({ gh: o.gh, host, user: o.user ?? null, platform: o.platform }) : null;
  const source = command ? ["--command", command] : o.source === "ref" ? ["--ref", String(o.ref).trim()] : [];
  const head = terminal ? [] : ["--no-input"];
  const secret = host === "github.com"
    ? [...head, "secret", "set", "github", ...where, ...(old && !terminal ? ["--force"] : []), ...source]
    // Always with a stand-in: without one, sbx would update any other secret for the same host.
    : [...head, "secret", "set-custom", ...where, "--host", host, "--header", "Authorization", "--placeholder", old?.placeholder ?? `${STANDIN_PREFIX}{rand}`, ...(source.length ? ["--refresh", "55m", ...source] : [])];
  const rule = allowed === false ? buildRule({ decision: "allow", resources: `${host}:443`, sandbox: o.sandbox, protocols: ["tcp"] }, { validSandbox }) : null;
  if (rule?.errors.length) return { errors: rule.errors };
  const summary = [
    `Token: ${command ? `sbx runs "${command}" on this computer when it needs the token, so there is no copy to keep up to date` : terminal ? "you type it in a terminal, where sbx asks for it without showing it" : "sbx reads it from your vault when it needs it"}. It's used for ${scope === "sandbox" ? `${o.sandbox} only` : "every sandbox"}. The sandbox never holds it: it sends a stand-in, and Docker's proxy puts the token into requests to ${host}.`,
    ...(old ? [`This replaces the token already set up here for ${host}.`] : []),
    ...(rule ? [`Network: ${o.sandbox} may connect to ${host}:443 (blocked now).`] : []),
    ...(host === "github.com" ? [] : [`Inside ${o.sandbox}: git and gh are signed in to ${host} with the stand-in.`]),
    `Everything the token may do on ${host}, programs in the sandbox can do too. Use a token with only the access they need.`,
  ];
  return { errors: [], host, scope, secret, terminal, network: rule?.argv ?? null, replaces: !!old, summary };
}

/** Results of setup and test, in plain words. → { ok, level, lines, warnings } (warnings: also in lines) */
export function describeSetup(host, setup, test, sandbox) {
  const lines = [], warnings = [];
  let ok = true, level = "success";
  const warn = t => { lines.push(t); warnings.push(t); level = "warning"; };
  if (setup) {
    if (setup["setup.git"] === "failed") { ok = false; warn("git couldn't be set up inside the sandbox."); }
    if (setup["setup.gh"]?.startsWith("failed")) warn(`gh couldn't sign in: ${redactText(setup["setup.gh"].replace(/^failed:\s*/, "")) || "no message"}.`);
    if (setup["setup.gh"] === "missing") lines.push("gh isn't installed in this sandbox, so only git was set up.");
    if (setup["setup.ssh"] === "ok") lines.push(`git@${host} addresses now use HTTPS inside the sandbox.`);
  }
  if (test) {
    const code = test["test.api"], login = LOGIN.test(test["test.login"] ?? "") ? test["test.login"] : null;
    if (code === "200") lines.unshift(`${sandbox} is signed in to ${host}${login ? ` as ${login}` : ""}.`);
    else if (code) {
      ok = false; level = "error";
      lines.unshift(test["test.blocked"] === "yes" ? `Docker's network rules block ${host}.`
        : code === "401" ? `${host} refused the token (401). It may have expired, or this computer's GitHub CLI may be signed out of ${host}.`
          : code === "000" ? `Couldn't reach ${host} from this computer through Docker's proxy${test["test.error"] ? `: ${redactText(test["test.error"]).slice(0, 200)}` : ""}. Check the VPN and the server's certificate.`
            : `${host} answered ${code}.`);
    }
    if (code === "200") {
      const git = test["test.git"] ?? "";
      if (test["test.basic"] && test["test.basic"] !== "200") warn(`The token isn't accepted the way git sends it (${test["test.basic"]}). A newer sbx may be needed for git.`);
      else if (git.startsWith("failed ")) warn(`git couldn't read the project's remote "${git.slice(7)}". The token may lack access to that repository.`);
      else if (git.startsWith("ssh ")) warn(`The project's remote "${git.slice(4)}" uses SSH, which doesn't use this token. Turn on "Use HTTPS for git@${host} addresses" to change that.`);
      else if (git.startsWith("ok ")) lines.push(`git can read the project's remote "${git.slice(3)}".`);
      if (test["test.gh"] === "failed" && !setup?.["setup.gh"]?.startsWith("failed")) warn("gh isn't signed in.");
      else if (test["test.gh"] === "ok") lines.push("gh works.");
    }
  }
  return { ok, level, lines, warnings };
}

const KEY = /^[A-Za-z][A-Za-z0-9-]*\.(?:[^\x00-\x1f]+\.)?[A-Za-z][A-Za-z0-9-]*$/;
/** Can this setting be changed from the panel? → error text or null. git: parseGit() for repeated keys. */
export function checkSetting(key, value, git = null) {
  const k = String(key ?? "").trim();
  if (!KEY.test(k) || k.length > 300) return "A setting looks like section.name, for example pull.rebase.";
  if (/^(safe\.directory|include\.path|includeif\..*)$/i.test(k)) return "Docker manages this setting. Change it in a shell in the sandbox if you need to.";
  const same = (git?.entries ?? []).filter(e => e.scope === "global" && e.key.toLowerCase() === k.toLowerCase());
  if (same.length > 1) return "This setting has several values. Change it in a shell in the sandbox.";
  if (value === undefined) return null;
  const v = String(value ?? "");
  if (!v.trim()) return "Enter a value.";
  if (v.length > 2000 || /[\x00-\x1f\x7f]/.test(v)) return "The value must be one line.";
  const r = redactGitEntry(k, v);
  if (r.hidden || r.key !== k) return "This looks like it contains a password or token. Git settings are readable by every program in the sandbox: use GitHub access above, or Secrets.";
  return null;
}

/** git config --global, inside the sandbox. "--" keeps a value that starts with "-" a value. */
export function setSettingArgv(name, key, value, git = null) {
  const e = checkSetting(key, value, git);
  if (e) throw new Error(e);
  if (!validSandboxName(name)) throw new Error("invalid sandbox name");
  return ["--no-input", "exec", name, "git", "config", "--global", "--replace-all", "--", key.trim(), String(value).trim()];
}
export function unsetSettingArgv(name, key) {
  const e = checkSetting(key);
  if (e) throw new Error(e);
  if (!validSandboxName(name)) throw new Error("invalid sandbox name");
  return ["--no-input", "exec", name, "git", "config", "--global", "--unset-all", "--", key.trim()];
}

/** Name and email for commits → error text or null. */
export function checkIdentity(name, email) {
  const n = String(name ?? "").trim(), e = String(email ?? "").trim();
  if (!n || !e) return "Enter both a name and an email address.";
  if (/[\x00-\x1f<>]/.test(n) || n.length > 200) return "The name can't contain < or >.";
  if (!/^[^\s<>@]+@[^\s<>@]+$/.test(e) || e.length > 254) return "Enter an email address such as you@example.com.";
  return null;
}

/** A setting's value as the panel shows it (already redacted by parseGit). */
export function settingText(e) {
  if (e.value === null) return "(set)";
  if (e.value === "") return /\.helper$/i.test(e.key) ? "(none: other helpers are switched off here)" : "(empty)";
  if (/\.helper$/i.test(e.key) && e.standin) return "signs in with Docker's stand-in";
  return e.value.replaceAll("\n", " ⏎ ");
}

/** Settings people often want in a sandbox. */
export const COMMON_SETTINGS = [
  { key: "pull.rebase", value: "true" }, { key: "push.autoSetupRemote", value: "true" }, { key: "init.defaultBranch", value: "main" },
  { key: "core.autocrlf", value: "input" }, { key: "fetch.prune", value: "true" },
];
