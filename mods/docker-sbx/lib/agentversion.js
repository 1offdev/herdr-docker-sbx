// Agent versions and updates. Pure: no "herdr" import.
//
// How Docker Sandboxes ships agents (docs.docker.com/ai/sandboxes, verified with sbx 0.55):
// - Each built-in agent is a kit image, docker.io/sbx/<agent>, tagged with the agent's version
//   (sbx/codex:0.174.0, sbx/claude:2.1.337) plus "latest". `sbx inspect --json` lists the kit a
//   sandbox was built from by digest ("kits": ["docker.io/sbx/codex@sha256:…"]); the Docker Hub tag
//   with the same digest names that version.
// - Pulling a newer kit doesn't change existing sandboxes. Docker's documented way to get a new kit
//   is to create a new sandbox (`sbx create --pull always …`); removing a sandbox deletes its
//   filesystem, including agent histories stored inside it. The panel never does that for an update.
// - Some agents update themselves inside the sandbox with their vendor's own command. Codex ships
//   `codex update` (verified: re-runs OpenAI's installer, needs chatgpt.com and releases.openai.com,
//   both allowed by sbx's default rules). Claude Code ships `claude update`. Only those are offered;
//   every other agent gets instructions. The updater changes that sandbox only, not the kit.
// - The installed version is what `<binary> --version` prints inside a running sandbox (the binary
//   name comes from `sbx kit inspect`, "Binary:"). The panel never starts a sandbox to read it.

import { validSandboxName } from "./sbx.js";

/** Agents with an official self-update command, and what it is. */
export const UPDATERS = Object.freeze({
  codex: { argv: ["codex", "update"], what: "Codex's own updater (codex update), which re-runs OpenAI's installer" },
  claude: { argv: ["claude", "update"], what: "Claude Code's own updater (claude update)" },
});

const BINARY = /^[a-z0-9][a-z0-9._-]{0,40}$/;
const REPO = /^docker\.io\/([a-z0-9]+(?:[._-][a-z0-9]+)*)\/([a-z0-9]+(?:[._-][a-z0-9]+)*)$/;

/** `sbx inspect --json` → { repo: "docker.io/sbx/codex", digest } for the first kit, or null. */
export function kitOf(inspect) {
  const k = Array.isArray(inspect?.kits) ? inspect.kits.find(x => typeof x === "string") : null;
  const m = k ? /^([^@\s]+)@(sha256:[0-9a-f]{64})$/.exec(k) : null;
  if (!m) return null;
  const repo = m[1].includes("/") && !m[1].split("/")[0].includes(".") ? `docker.io/${m[1]}` : m[1];
  return { repo, digest: m[2], ref: k };
}

/** `sbx kit inspect <ref>` text → the agent's binary name ("Binary: codex"), or null. */
export function binaryFromKit(text) {
  const b = /^\s*Binary:\s*(\S+)\s*$/m.exec(String(text ?? ""))?.[1] ?? null;
  return b && BINARY.test(b) ? b : null;
}

export function versionArgv(sandbox, binary) {
  if (!validSandboxName(sandbox) || !BINARY.test(binary ?? "")) throw new Error("invalid");
  return ["--no-input", "exec", sandbox, binary, "--version"];
}

/** First version number in `--version` output ("codex-cli 0.174.0", "2.1.337 (Claude Code)"). */
export function parseVersion(text) {
  return /(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/.exec(String(text ?? ""))?.[1] ?? null;
}

/** Docker Hub's tag list for a docker.io kit repository, or null for other registries. */
export function hubTagsUrl(repo) {
  const m = REPO.exec(String(repo ?? ""));
  return m ? `https://hub.docker.com/v2/repositories/${m[1]}/${m[2]}/tags?page_size=50&ordering=last_updated` : null;
}

export const curlArgv = url => ["-fsSL", "--proto", "=https", "--max-time", "20", "--", url];

/**
 * Docker Hub tags JSON + the sandbox's kit digest → { kit, latest, newer }.
 * kit: the version tag sharing the sandbox's digest; latest: the version tag sharing "latest"'s digest.
 */
export function parseHubTags(text, digest) {
  let d;
  try { d = typeof text === "string" ? JSON.parse(text) : text; } catch { return { kit: null, latest: null, newer: null }; }
  const tags = (Array.isArray(d?.results) ? d.results : []).filter(t => typeof t?.name === "string" && typeof t?.digest === "string");
  const named = (dg) => tags.find(t => t.digest === dg && t.name !== "latest" && /^\d/.test(t.name))?.name ?? null;
  const latestDigest = tags.find(t => t.name === "latest")?.digest ?? null;
  const kit = digest ? named(digest) : null;
  const latest = latestDigest ? named(latestDigest) : null;
  return { kit, latest, newer: kit && latest ? compareVersions(latest, kit) > 0 : digest && latestDigest ? digest !== latestDigest : null };
}

export function compareVersions(a, b) {
  const pa = String(a).split(/[.+-]/).map(x => (/^\d+$/.test(x) ? +x : x)), pb = String(b).split(/[.+-]/).map(x => (/^\d+$/.test(x) ? +x : x));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0, y = pb[i] ?? 0;
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return x - y;
    return String(x) < String(y) ? -1 : 1;
  }
  return 0;
}

/** The self-update argv for an agent, run inside its sandbox, or null when none is offered. */
export function updateArgv(sandbox, agent) {
  const u = UPDATERS[agent];
  if (!u || !validSandboxName(sandbox)) return null;
  return ["--no-input", "exec", sandbox, ...u.argv];
}

/** What the panel says about getting a newer version, per agent. */
export function updateAdvice({ agent, sandbox, installed, kit, latest, repo }) {
  const lines = [];
  const u = UPDATERS[agent];
  if (u) lines.push(`${agent} can update itself inside ${sandbox} with ${u.what}. It changes this sandbox only: new sandboxes still start from the kit${kit ? ` (${kit})` : ""}.`);
  else lines.push(`${agent ?? "This agent"} has no updater the panel can run. Docker ships it as a kit${repo ? ` (${repo})` : ""}; existing sandboxes keep the version they were created with.`);
  if (latest) lines.push(`To start from the newest kit (${latest}): create a new sandbox for ${agent} — New sandbox here, or sbx create --pull always ${agent} <folder>. Duplicate copies this one's settings; with its filesystem snapshot it would also keep the old version.`);
  lines.push("Removing a sandbox deletes everything inside it, including conversation histories stored there. The panel never removes a sandbox to update an agent.");
  if (installed && kit && installed !== kit) lines.push(`Installed ${installed} differs from the kit's ${kit}: the agent was updated inside this sandbox.`);
  return lines;
}
