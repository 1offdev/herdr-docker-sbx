// Workspace protection and host/sandbox path handling. Pure: no "herdr" import.
//
// A sandbox gets read/write access to every host folder it mounts. This module refuses or warns
// about folders that would hand a sandbox far more than a project: filesystem and drive roots,
// network-share and volume roots, the home folder and its parents, system folders, credential
// stores and folders the person protected. It is a JavaScript port of an earlier Rust implementation's
// workspace_guard.rs (same rules and tests), so both tools judge a path the same way.
//
// Classification works on normalised path strings with an explicit style ("unix" | "windows"),
// so the Windows rules (drive letters, UNC shares, case-insensitivity) are unit-tested on every
// OS. Resolving symlinks and junctions needs the real filesystem: the panel runs RESOLVE_SH
// (macOS, Linux) or RESOLVE_PS1 (Windows) and passes the result in as `resolved`.
//
// This adds to Docker's own checks; it never turns them off (the mod never sets
// mounts.allowSensitiveState).

export const ACTIONS = ["allow", "warn", "block"];
const rank = a => ACTIONS.indexOf(a);

export const DEFAULT_GUARD = Object.freeze({
  enabled: true,
  roots: "block",
  home: "block",
  system: "block",
  credentials: "block",
  volumeRoots: "warn",
  userPaths: [],               // [{ path, action }]
  allowBlockOverride: false,   // a blocked path can then be mounted after a deliberate confirmation
});

export const styleOf = platform => (platform === "win32" ? "windows" : "unix");
/** macOS (APFS/HFS+ default) and Windows compare paths case-insensitively. */
export const caseInsensitive = platform => platform === "win32" || platform === "darwin";

/** "~" and "~/x" against the given home (both styles). */
export function expandHome(p, home) {
  const s = String(p ?? "").trim();
  if (!home) return s;
  if (s === "~") return home;
  if (/^~[\\/]/.test(s)) return home.replace(/[\\/]+$/, "") + s.slice(1);
  return s;
}

function splitPrefix(p, style) {
  if (style === "windows") {
    if (p.startsWith("//")) {
      const parts = p.slice(2).split("/");
      const server = parts[0] ?? "", share = parts[1] ?? "";
      return [`//${server}/${share}`, parts.slice(2).join("/")];
    }
    const m = /^([A-Za-z]):\/?(.*)$/.exec(p);
    if (m) return [`${m[1].toUpperCase()}:/`, m[2]];
    if (p.startsWith("/")) return ["/", p.slice(1)];
    return ["", p];
  }
  return p.startsWith("/") ? ["/", p.slice(1)] : ["", p];
}

/**
 * Lexical normalisation to forward-slash form: drops ".", folds "..", collapses separators,
 * strips Windows verbatim prefixes (\\?\, \\?\UNC\), keeps drive letters and UNC roots.
 * No trailing slash except on roots.
 */
export function normalize(path, style) {
  let p = String(path ?? "");
  if (style === "windows") {
    p = p.replace(/\\/g, "/");
    if (p.startsWith("//?/UNC/")) p = "//" + p.slice(8);
    else if (p.startsWith("//?/")) p = p.slice(4);
  }
  const [prefix, rest] = splitPrefix(p, style);
  const out = [];
  for (const seg of rest.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") { if (out.length && out[out.length - 1] !== "..") out.pop(); else if (!prefix) out.push(".."); continue; }
    out.push(seg);
  }
  const body = out.join("/");
  if (!prefix) return body || ".";
  if (prefix.startsWith("//")) return body ? `${prefix}/${body}` : prefix;
  return prefix + body;
}

export function isAbsolute(p, style) {
  const s = String(p ?? "");
  return splitPrefix(style === "windows" ? s.replace(/\\/g, "/") : s, style)[0] !== "";
}

const key = (p, ci) => (ci ? p.toLowerCase() : p);
/** `a` equals or lies inside `b` (both normalised). */
export function within(a, b, ci) {
  const A = key(a, ci), B = key(b, ci);
  if (A === B) return true;
  return A.startsWith(B.endsWith("/") ? B : B + "/");
}

const CREDENTIALS = [
  ".ssh", ".gnupg", ".aws", ".azure", ".config/gcloud", ".kube", ".docker", ".config/gh", ".netrc", ".npmrc", ".pypirc", ".git-credentials",
  ".password-store", ".local/share/keyrings", ".config/com.docker.sandboxes", ".config/sandboxes", ".local/state/sandboxes", ".sbx", ".claude", ".codex",
  ".config/herdr-app", ".config/herdr", ".herdr",
  "Library/Keychains", "Library/Application Support", "Library/Containers", "Library/Mail", "Library/Messages", "Library/Cookies",
  "AppData", "NTUSER.DAT",
];

/** Built-in rules for a platform style, given the user's home folder. */
export function builtinRules(style, home, guard = DEFAULT_GUARD) {
  const v = [];
  const add = (path, reach, action, kind, reason) => v.push({ path: normalize(path, style), reach, action, kind, reason });
  if (style === "unix") {
    add("/", "broad", guard.roots, "root", "the filesystem root");
    for (const d of ["/Users", "/home", "/root", "/Volumes", "/mnt", "/media", "/run/media", "/private"]) add(d, "broad", guard.home, "parent", "a folder containing every user's or volume's files");
    for (const d of ["/etc", "/usr", "/bin", "/sbin", "/lib", "/lib64", "/boot", "/dev", "/proc", "/sys", "/var", "/opt", "/System", "/Library", "/Applications", "/private/etc", "/private/var", "/snap"]) add(d, "sensitive", guard.system, "system", "a system folder");
  } else {
    for (let c = 65; c <= 90; c++) add(`${String.fromCharCode(c)}:/`, "broad", guard.roots, "root", "an entire drive");
    add("C:/Users", "broad", guard.home, "parent", "the folder containing every user's files");
    for (const d of ["C:/Windows", "C:/Program Files", "C:/Program Files (x86)", "C:/ProgramData", "C:/Users/Public", "C:/$Recycle.Bin", "C:/System Volume Information"]) add(d, "sensitive", guard.system, "system", "a system folder");
  }
  if (home) {
    const h = normalize(home, style);
    add(h, "broad", guard.home, "home", "your entire home folder");
    for (const c of CREDENTIALS) add(`${h}/${c}`, "sensitive", guard.credentials, "credentials", "credentials or private application data");
  }
  return v;
}

function volumeRoot(p, style) {
  if (style === "windows") {
    const [prefix, rest] = splitPrefix(p, style);
    return prefix.startsWith("//") && !rest ? prefix : null;
  }
  const segs = p.replace(/^\/+/, "").split("/");
  if ((segs[0] === "Volumes" || segs[0] === "mnt") && segs.length === 2 && segs[1]) return `/${segs[0]}/${segs[1]}`;
  if (segs[0] === "media" && segs.length === 3 && segs[1] && segs[2]) return p;
  if (segs[0] === "run" && segs[1] === "media" && segs.length === 4 && segs[2] && segs[3]) return p;
  if (segs[0] === "media" && segs.length === 2 && segs[1]) return `/media/${segs[1]}`;
  return null;
}

/** Raw findings for one normalised, resolved path: [{ action, kind, protected, message }]. */
export function classify(resolved, style, ci, rules, guard = DEFAULT_GUARD) {
  const out = [];
  if (!guard.enabled) return out;
  for (const r of rules) {
    if (r.action === "allow") continue;
    const hit = r.reach === "broad" ? within(r.path, resolved, ci) : within(resolved, r.path, ci) || within(r.path, resolved, ci);
    if (!hit) continue;
    const message = key(resolved, ci) === key(r.path, ci) ? `${resolved} is ${r.reason}.`
      : within(r.path, resolved, ci) ? `${resolved} contains ${r.path} (${r.reason}).`
      : `${resolved} is inside ${r.path} (${r.reason}).`;
    out.push({ action: r.action, kind: r.kind, protected: r.path, message });
  }
  if (guard.volumeRoots !== "allow") {
    const v = volumeRoot(resolved, style);
    if (v && key(v, ci) === key(resolved, ci)) out.push({ action: guard.volumeRoots, kind: "volume", protected: v, message: `${resolved} is the root of a mounted volume or network share; the sandbox would see the entire volume.` });
  }
  out.sort((a, b) => rank(b.action) - rank(a.action));
  const seen = new Set();
  return out.filter(f => (seen.has(f.protected) ? false : seen.add(f.protected)));
}

/** All rules for a host: built-ins plus the person's protected folders. */
export function rulesFor({ platform, home, guard = DEFAULT_GUARD }) {
  const style = styleOf(platform);
  const rules = builtinRules(style, home, guard);
  for (const u of guard.userPaths ?? []) {
    const p = String(u?.path ?? "").trim();
    if (p) rules.push({ path: normalize(expandHome(p, home), style), reach: "sensitive", action: ACTIONS.includes(u.action) ? u.action : "block", kind: "user", reason: "a folder you protected" });
  }
  return rules;
}

/**
 * Protected paths strictly inside `resolved` whose existence decides a "contains" finding.
 * The panel asks the resolver which of them exist (only existing ones are reported, as in
 * the earlier implementation). Folders the person protected always count.
 */
export function containedCandidates(resolved, { platform, home, guard = DEFAULT_GUARD }) {
  const style = styleOf(platform), ci = caseInsensitive(platform);
  const r = normalize(resolved, style);
  return rulesFor({ platform, home, guard }).filter(x => x.action !== "allow" && x.kind !== "user" && key(x.path, ci) !== key(r, ci) && within(x.path, r, ci)).map(x => x.path);
}

/**
 * Full check of one requested host path.
 * input: what the person typed or picked; resolved: after following links (the resolver's
 * answer), or the lexical form when unknown; existing: protected paths inside it that exist.
 * Returns findings [{ input, resolved, action, kind, protected, message }], worst first.
 */
export function checkPath(input, { platform, home, guard = DEFAULT_GUARD, resolved = null, existing = null }) {
  const style = styleOf(platform), ci = caseInsensitive(platform);
  const expanded = expandHome(input, home);
  const res = normalize(resolved ?? expanded, style);
  const findings = [];
  if (!isAbsolute(expanded, style)) {
    findings.push({ input, resolved: res, action: "block", kind: "relative", protected: "", message: "Workspace paths must be absolute." });
    return findings;
  }
  const raw = classify(res, style, ci, rulesFor({ platform, home, guard }), guard);
  const known = existing ? new Set(existing.map(p => key(normalize(p, style), ci))) : null;
  const contained = new Map();
  for (const f of raw) {
    const contains = key(f.protected, ci) !== key(res, ci) && within(f.protected, res, ci);
    if (contains) {
      // Only protected paths that exist inside it (folders the person protected always count).
      if (f.kind === "user" || f.kind === "root" || f.kind === "parent" || f.kind === "home" || !known || known.has(key(f.protected, ci))) {
        const k = `${f.action}|${f.kind}`;
        contained.set(k, [...(contained.get(k) ?? []), f.protected]);
      }
      continue;
    }
    findings.push({ input, resolved: res, ...f });
  }
  const what = { credentials: "credentials or private app data", system: "system folders", user: "folders you protected", home: "your home folder", parent: "folders holding every user's files", root: "a filesystem root" };
  for (const [k, list] of contained) {
    const [action, kind] = k.split("|");
    const shown = list.slice(0, 3).map(p => (key(p, ci).startsWith(key(res, ci) + "/") ? p.slice(res.length + 1) : p));
    findings.push({ input, resolved: res, action, kind, protected: list[0], message: `It contains ${what[kind] ?? "protected folders"} (${shown.join(", ")}${list.length > 3 ? ` and ${list.length - 3} more` : ""}).` });
  }
  findings.sort((a, b) => rank(b.action) - rank(a.action));
  return findings;
}

export const worst = findings => findings.reduce((w, f) => (rank(f.action) > rank(w) ? f.action : w), "allow");

/**
 * Verdict over every host path a request mounts.
 * acknowledged: inputs the person explicitly accepted. A warning is then accepted; a block only
 * when the guard allows overrides. Relative paths are never accepted.
 * → { ok, findings, overridden, needs: "none" | "confirm" | "blocked" }
 */
export function checkAll(paths, opts, acknowledged = []) {
  const findings = [], overridden = [];
  let blocked = false, confirm = false;
  for (const entry of paths) {
    const p = typeof entry === "string" ? entry : entry?.input;
    if (!String(p ?? "").trim()) continue;
    const f = checkPath(p, { ...opts, resolved: entry?.resolved ?? null, existing: entry?.existing ?? null });
    if (!f.length) continue;
    findings.push(...f);
    const w = worst(f);
    const hard = f.some(x => x.kind === "relative");
    const acked = acknowledged.includes(p);
    const allowed = !hard && (w === "warn" || (w === "block" && opts.guard?.allowBlockOverride));
    if (allowed && acked) overridden.push(p);
    else if (allowed) confirm = true;
    else if (w !== "allow") blocked = true;
  }
  return { ok: !blocked && !confirm, findings, overridden, needs: blocked ? "blocked" : confirm ? "confirm" : "none" };
}

/** The volume a path depends on (external drive, network share), or null for the system volume. */
export function requiredVolume(path, platform) {
  const style = styleOf(platform);
  const p = normalize(path, style);
  if (style === "windows") {
    const [prefix] = splitPrefix(p, style);
    return !prefix || prefix.toUpperCase() === "C:/" ? null : prefix;
  }
  const s = p.replace(/^\/+/, "").split("/");
  if ((s[0] === "Volumes" || s[0] === "mnt") && s[1]) return `/${s[0]}/${s[1]}`;
  if (s[0] === "media" && s[1] && s[2]) return `/media/${s[1]}/${s[2]}`;
  if (s[0] === "run" && s[1] === "media" && s[2] && s[3]) return `/run/media/${s[2]}/${s[3]}`;
  return null;
}

/** A host path for display in the platform's own separators. */
export const displayPath = (p, platform) => (platform === "win32" ? String(p).replace(/\//g, "\\") : String(p));

/** A folder name typed in a form: one segment, no separators, not "." or "..". */
export const validFolderName = n => typeof n === "string" && n.trim() === n && n.length > 0 && n.length <= 255 && !/[\\/\x00-\x1f]/.test(n) && n !== "." && n !== "..";

/** default folder + project name → a suggested workspace path (null if either is unusable). */
export function suggestWorkspace(base, name, { platform, home }) {
  const b = expandHome(base, home);
  if (!b || !validFolderName(name) || !isAbsolute(b, styleOf(platform))) return null;
  const sep = platform === "win32" ? "\\" : "/";
  return b.replace(/[\\/]+$/, "") + sep + name;
}

// ---- resolution against the real filesystem (run by the panel through exec) -----------------

/**
 * POSIX sh: `sh -c RESOLVE_SH hds-resolve <path> [candidate...]`. The path is an argument, never
 * part of the script. Follows symlinks in the longest existing prefix (cd -P / pwd -P) and appends
 * the missing rest lexically, so it also works for folders that don't exist yet. Prints
 *   resolved=<path>  exists=yes|no  dir=yes|no  writable=yes|no  parent_writable=yes|no
 *   has=<candidate>  (for each candidate that exists)
 */
export const RESOLVE_SH = `p=$1; shift
case "$p" in /*) ;; *) printf 'error=relative\\n'; exit 0 ;; esac
cur=$p; tail=
while [ ! -e "$cur" ] && [ "$cur" != / ]; do tail="/\${cur##*/}$tail"; cur=\${cur%/*}; [ -n "$cur" ] || cur=/; done
if [ -d "$cur" ]; then r=$(cd -P -- "$cur" 2>/dev/null && pwd -P) || r=$cur
else d=\${cur%/*}; [ -n "$d" ] || d=/; r=$(cd -P -- "$d" 2>/dev/null && pwd -P)/\${cur##*/} || r=$cur; fi
r=\${r%/}; [ -n "$r" ] || r=/
printf 'resolved=%s%s\\n' "$([ "$r" = / ] && [ -n "$tail" ] && echo || echo "$r")" "$tail"
[ -e "$p" ] && echo exists=yes || echo exists=no
[ -d "$p" ] && echo dir=yes || echo dir=no
[ -w "$p" ] && echo writable=yes || echo writable=no
[ -w "$cur" ] && echo parent_writable=yes || echo parent_writable=no
for c in "$@"; do [ -e "$c" ] && printf 'has=%s\\n' "$c"; done
echo end=ok`;

/**
 * Windows PowerShell 5.1+ helper, written once to the mod's data folder and run with
 * `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File <it> <mode> <path> [candidate...]`.
 * -File passes arguments literally (-Command would join them into code, so it is never used with
 * a path). Modes: "resolve" follows junctions and symbolic links component by component and
 * prints the same lines as RESOLVE_SH; "mkdir" creates the folder.
 */
export const HELPER_PS1 = `param([string]$Mode, [string]$P)
$ErrorActionPreference = 'SilentlyContinue'
# 0.3.1: UTF-8 output. Windows PowerShell otherwise writes the console code page, which turned
# non-ASCII folder names into replacement characters for the mod (found on Windows). Keep this
# script ASCII: Windows PowerShell 5.1 reads a .ps1 without a BOM in the ANSI code page.
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
if (-not [System.IO.Path]::IsPathRooted($P)) { 'error=relative'; exit 0 }
if ($Mode -eq 'mkdir') {
  try { [void][System.IO.Directory]::CreateDirectory($P); 'created=yes' } catch { 'error=' + ($_.Exception.Message -replace '[\\r\\n]', ' ') }
  'end=ok'; exit 0
}
$full = [System.IO.Path]::GetFullPath($P)
$root = [System.IO.Path]::GetPathRoot($full)
$segs = $full.Substring($root.Length).Split([char[]]@('\\','/'), [System.StringSplitOptions]::RemoveEmptyEntries)
$cur = $root; $missing = $false
foreach ($s in $segs) {
  $cur = [System.IO.Path]::Combine($cur, $s)
  if ($missing) { continue }
  for ($n = 0; $n -lt 32; $n++) {
    $it = Get-Item -LiteralPath $cur -Force
    if (-not $it) { $missing = $true; break }
    if ($it.LinkType -and $it.Target) {
      $t = @($it.Target)[0]
      if (-not [System.IO.Path]::IsPathRooted($t)) { $t = [System.IO.Path]::Combine([System.IO.Path]::GetDirectoryName($cur), $t) }
      $cur = [System.IO.Path]::GetFullPath($t)
    } else { break }
  }
}
'resolved=' + $cur
if (Test-Path -LiteralPath $P) { 'exists=yes' } else { 'exists=no' }
if (Test-Path -LiteralPath $P -PathType Container) { 'dir=yes' } else { 'dir=no' }
'writable=unknown'
'parent_writable=unknown'
foreach ($c in $args) { if (Test-Path -LiteralPath $c) { 'has=' + $c } }
'end=ok'
`;

const PS = ps1Path => ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", ps1Path];

/** argv for the resolver on this platform. ps1Path: where the panel wrote HELPER_PS1. */
export function resolveArgv(path, candidates, { platform, ps1Path }) {
  if (platform === "win32") return { command: "powershell.exe", args: [...PS(ps1Path), "resolve", path, ...candidates] };
  return { command: "/bin/sh", args: ["-c", RESOLVE_SH, "hds-resolve", path, ...candidates] };
}

export function parseResolve(text) {
  const r = { has: [] };
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const i = line.indexOf("=");
    if (i <= 0) continue;
    const k = line.slice(0, i), v = line.slice(i + 1);
    if (k === "has") r.has.push(v); else r[k] = v;
  }
  return {
    complete: r.end === "ok", error: r.error ?? null, resolved: r.resolved || null, has: r.has,
    exists: r.exists === "yes", dir: r.dir === "yes",
    writable: r.writable === "yes" ? true : r.writable === "no" ? false : null,
    parentWritable: r.parent_writable === "yes" ? true : r.parent_writable === "no" ? false : null,
  };
}

/** argv to create a missing folder (only after the person confirms). */
export function mkdirArgv(path, { platform, ps1Path }) {
  if (platform === "win32") return { command: "powershell.exe", args: [...PS(ps1Path), "mkdir", path] };
  return { command: "mkdir", args: ["-p", "--", path] };
}
