// Docker Sandboxes shared skills. Pure: no "herdr" import.
//
// Verified live with sbx 0.55 on Linux:
// - `skills ls --json` → { store, skills: [names] }. No sources there.
// - sbx records each skill's source in <store>-metadata/sources.json ("agent-skills-metadata" next
//   to "agent-skills"): { version: 1, skills: { name: { repository, commit } } }. Undocumented; the
//   panel only reads it, and treats a missing or different file as "source unknown".
// - `skills add` accepts remote Git URLs and owner/repo, refuses file:// ("invalid protocol"); re-adding
//   an installed skill asks, so under --no-input it needs --force. `skills update NAME` replaces the
//   skill and records the new commit; an up-to-date one says "already up to date".
// - In a claude sandbox (default mode) ~/.claude/skills was the store, read-only as a whole: a skill
//   added or removed on this computer appeared or vanished there at once, without a restart (sbx's
//   help says new ones appear at the next start). Agents may still read skills only at startup.
// - `skills import --dry-run --verbose` prints what it would import from the agent folders on this
//   computer; nothing changes.

const asJson = t => (typeof t === "string" ? (t.trim() ? JSON.parse(t) : null) : t);
export const validSkillName = n => typeof n === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(n);

/** `sbx skills ls --json` → { store, skills: [name] } */
export function parseSkillsList(text) {
  const d = asJson(text) ?? {};
  const raw = Array.isArray(d.skills) ? d.skills : Array.isArray(d) ? d : [];
  return { store: typeof d.store === "string" ? d.store : null, skills: raw.map(x => (typeof x === "string" ? x : x?.name)).filter(validSkillName) };
}

/** Where sbx keeps skill sources, next to the store it reports (observed layout; may change). */
export function sourcesPath(store) {
  if (typeof store !== "string" || !store) return null;
  const sep = store.includes("\\") && !store.includes("/") ? "\\" : "/";
  const trimmed = store.replace(/[\\/]+$/, "");
  const base = trimmed.slice(trimmed.lastIndexOf(sep) + 1);
  return `${trimmed.slice(0, trimmed.length - base.length)}${base}-metadata${sep}sources.json`;
}

/** An address for display: credentials in it are never shown. */
export function displayRepo(repo) {
  return String(repo ?? "").replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]*@/i, "$1•••@");
}
const hasCredentials = repo => /^[a-z][a-z0-9+.-]*:\/\/[^/@\s]*:[^/@\s]*@/i.test(repo) || /^https?:\/\/[^/@\s]+@/i.test(repo);

/** sources.json → Map name → { repository (for display), commit, checkable, gitUrl } */
export function parseSources(text) {
  const out = new Map();
  let d;
  try { d = asJson(text); } catch { return out; }
  for (const [name, v] of Object.entries(d?.skills ?? {})) {
    if (!validSkillName(name) || !v || typeof v.repository !== "string") continue;
    const repo = v.repository;
    const creds = hasCredentials(repo);
    out.set(name, {
      repository: displayRepo(repo),
      commit: typeof v.commit === "string" && /^[0-9a-f]{7,64}$/.test(v.commit) ? v.commit : null,
      // A check would put credentials in git's argv, so an address that carries them isn't checked.
      checkable: !creds && !!gitUrl(repo),
      gitUrl: creds ? null : gitUrl(repo),
    });
  }
  return out;
}

/**
 * A repository as the person typed it → { errors, repo (for sbx), gitUrl (for the preview) }.
 * Remote Git URLs (https, ssh, git) or GitHub owner/repo, as sbx accepts.
 */
export function checkRepo(input) {
  const repo = String(input ?? "").trim();
  const errors = [];
  if (!repo) errors.push("Enter a Git URL or GitHub owner/repository.");
  else if (/^-/.test(repo) || /\s|[\x00-\x1f]/.test(repo)) errors.push("Not a repository address.");
  else if (/^(file:|ext::|fd::)/i.test(repo) || /::/.test(repo)) errors.push("Only remote repositories: sbx refuses local paths and git's special transports.");
  else if (hasCredentials(repo)) errors.push("Don't put a token or password in the address: sbx stores it as written. Use a credential helper or SSH key instead.");
  else if (!gitUrl(repo)) errors.push("A Git URL (https://…, ssh://…, git@host:owner/repo) or GitHub owner/repository.");
  return { errors, repo: errors.length ? null : repo, gitUrl: errors.length ? null : gitUrl(repo) };
}

/** The address git uses for a preview or update check (owner/repo → GitHub, as sbx documents). */
export function gitUrl(repo) {
  const r = String(repo ?? "");
  if (/^(https:\/\/|ssh:\/\/|git:\/\/)[^\s/]+\/\S+$/i.test(r)) return r;
  if (/^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[A-Za-z0-9._/-]+$/.test(r)) return r;       // git@github.com:owner/repo(.git)
  if (/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/.test(r)) return `https://github.com/${r}`;
  return null;
}

// git runs on this computer with the repository the person chose. It is only fetched (never
// checked out) into the mod's own bare cache, which has no hooks; ext and file transports are off.
const GIT = ["-c", "protocol.ext.allow=never", "-c", "protocol.file.allow=never", "-c", "advice.detachedHead=false"];

/** The git commands of a preview, in order (cache: the mod's own bare repository folder). */
export function previewArgv(url, cache) {
  if (!gitUrl(url) || /^-/.test(url)) throw new Error("invalid repository");
  return {
    init: [...GIT, "init", "--quiet", "--bare", cache],
    fetch: [...GIT, `--git-dir=${cache}`, "fetch", "--quiet", "--depth=1", "--filter=blob:none", "--no-tags", "--", url, "HEAD"],
    head: [...GIT, `--git-dir=${cache}`, "rev-parse", "FETCH_HEAD"],
    list: [...GIT, `--git-dir=${cache}`, "ls-tree", "-r", "--name-only", "FETCH_HEAD"],
    show: path => [...GIT, `--git-dir=${cache}`, "show", `FETCH_HEAD:${path}`],
  };
}
export const lsRemoteArgv = url => { if (!gitUrl(url) || /^-/.test(url)) throw new Error("invalid repository"); return [...GIT, "ls-remote", "--", url, "HEAD"]; };
export const parseLsRemote = text => (/^([0-9a-f]{40,64})\s+HEAD$/m.exec(String(text ?? "")) ?? [])[1] ?? null;

/** SKILL.md paths in a tree listing (as sbx discovers them: any folder holding a SKILL.md). */
export const skillFiles = listing => String(listing ?? "").split(/\r?\n/).filter(p => /(^|\/)SKILL\.md$/.test(p) && !/(^|\/)\.[^/]/.test(p)).slice(0, 200);

/** name and description from SKILL.md front matter. sbx installs and selects skills by this name
 *  (verified: --skill=<folder> is "not found" when the name differs); the folder is a fallback. */
export function parseSkillMd(text, path = "") {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(text ?? ""));
  const lines = m ? m[1].split(/\r?\n/) : [];
  const field = k => {
    const i = lines.findIndex(l => l.startsWith(`${k}:`));
    if (i < 0) return null;
    let v = lines[i].slice(k.length + 1).trim();
    // YAML block scalars (description: > / |- …): the value is the following indented lines.
    if (/^[>|][+-]?\d*$/.test(v)) {
      const body = [];
      for (const l of lines.slice(i + 1)) { if (l.trim() && !/^\s/.test(l)) break; body.push(l.trim()); }
      v = v[0] === ">" ? body.filter(Boolean).join(" ") : body.join("\n").trim();
    }
    v = v.replace(/^["']|["']$/g, "").slice(0, 300);
    return v || null;
  };
  const folder = path.split("/").slice(-2, -1)[0] ?? null;
  return { name: field("name") ?? folder, description: field("description"), folder, path };
}

/** sbx argv. Names are validated; replacing installed skills needs --force (after confirmation). */
export function addArgv(repo, names = [], { force = false } = {}) {
  const c = checkRepo(repo);
  if (c.errors.length) throw new Error(c.errors[0]);
  for (const n of names) if (!validSkillName(n)) throw new Error("invalid skill name");
  return ["--no-input", "skills", "add", c.repo, ...names.map(n => `--skill=${n}`), ...(force ? ["--force"] : [])];
}
const names = list => { if (!list.length || !list.every(validSkillName)) throw new Error("invalid skill name"); return list; };
export const updateArgv = list => ["--no-input", "skills", "update", ...names(list)];
export const removeArgv = list => ["--no-input", "skills", "rm", "--force", ...names(list)];
export const importDryRunArgv = () => ["--no-input", "skills", "import", "--dry-run", "--verbose"];
export const importArgv = ({ force = false } = {}) => ["--no-input", "skills", "import", ...(force ? ["--force"] : [])];

/** `skills import --dry-run --verbose` → { would: [{name, from}], skipped: [{name, reason}], folders: [{path, found}], total } */
export function parseImportDryRun(text) {
  const would = [], skipped = [], folders = [];
  let from = null, total = null;
  for (const line of String(text ?? "").split(/\r?\n/)) {
    let m;
    if ((m = /^Skills directory found at (.+):$/.exec(line))) { from = m[1]; folders.push({ path: m[1], found: true }); }
    else if ((m = /^No skills directory found at (.+?);/.exec(line))) folders.push({ path: m[1], found: false });
    else if ((m = /^Would import skill "([^"]+)"/.exec(line))) would.push({ name: m[1], from });
    else if ((m = /^warning: skipping skill "([^"]+)"[^:]*: (.+)$/.exec(line))) skipped.push({ name: m[1], reason: m[2] });
    else if ((m = /^Dry run: (\d+) skills? would be imported/.exec(line))) total = Number(m[1]);
  }
  return { would, skipped, folders, total };
}

/** Plain-language note on when a change reaches sandboxes. */
export const REACH_NOTE = "Sandboxes share the store read-only. sbx says a new skill reaches a running sandbox at its next start; on the test computer it appeared at once. Agents may read skills only when they start, so start a new agent session to be sure.";
