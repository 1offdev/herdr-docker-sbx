// Agents inside a sandbox, launched through Herdr's own launcher.
// The argv comes from herdr's knownAgents({on: machine}) (programs.json `run`,
// e.g. Codex as `codex --no-daemon`); this module only maps sbx agent names to
// those entries, adds verified resume arguments and picks the folder. Pure.

import { parseMount } from "./platform.js";

// sbx 0.55 agents (`sbx run --help`): claude, codex, copilot, cursor, devin,
// docker-agent, droid, kiro, opencode, shell. Herdr's program keys are the same
// words; Cursor's process is `agent` (programs.json `match`).
const KEY = { claude: "claude", codex: "codex", copilot: "copilot", cursor: "cursor", devin: "devin",
  "docker-agent": "docker-agent", droid: "droid", gemini: "gemini", kiro: "kiro", opencode: "opencode" };

/** The Herdr program key for an sbx agent, or null for "shell" and unknown agents. */
export const agentKey = sbxAgent => (typeof sbxAgent === "string" ? KEY[sbxAgent.toLowerCase()] ?? null : null);

// Resume the most recent conversation, appended to the launcher's argv.
// Verified with the CLIs' own help: codex 0.174 `codex [--no-daemon] resume --last`;
// Claude Code 2.1 `claude --continue`. Others: not offered.
const RESUME = { codex: ["resume", "--last"], claude: ["--continue"] };
export const canResume = key => !!RESUME[key];

/**
 * entries: knownAgents({on}) result. Returns {argv, name} or an error object.
 * Never falls back to a shell: an agent that isn't installed is an error.
 */
export function agentLaunch(entries, key, { resume = false } = {}) {
  if (!key) return { error: "no-agent", text: "This sandbox has no agent configured. Open a shell instead." };
  const entry = (entries ?? []).find(e => e?.key === key);
  if (!entry || !Array.isArray(entry.run) || !entry.run.length) {
    return { error: "agent-unknown", text: `Herdr doesn't know how to start "${key}". Add it to programs.json with a "run" command.` };
  }
  if (!entry.installed) return { error: "agent-missing", text: `${entry.name || key} isn't installed in this sandbox (checked by Herdr in its login shell, at most once a minute). No shell was opened instead; use Open shell for one.` };
  if (resume && !RESUME[key]) return { error: "resume-unsupported", text: `Resuming isn't supported for ${entry.name || key}.` };
  if (entry.run.some(a => typeof a !== "string" || /[\x00-\x1f]/.test(a))) return { error: "agent-unknown", text: "The launcher command is invalid." };
  // Herdr Desktop starts an agent in the machine's login shell only when the argv is exactly its
  // `run`; with resume arguments added, the panel wraps it the same way so the agent sees the
  // sandbox's login PATH and leaves a shell behind when it exits. Arguments are positional
  // parameters, never part of the script text.
  return { argv: resume ? loginShell([...entry.run, ...RESUME[key]]) : [...entry.run], name: entry.name || key };
}

export const LOGIN_SHELL_SCRIPT = [
  'shell=${SHELL:-/bin/sh}',
  'case "${shell##*/}" in',
  '  sh|bash|zsh|dash|ksh) exec "$shell" -lic \'"$@"; exec "$0" -li\' "$shell" "$@" ;;',
  '  *) exec sh -lc \'"$@"; exec "${SHELL:-sh}" -i\' sh "$@" ;;',
  "esac",
].join("\n");

/** argv run in the machine's login shell (sandboxes are Linux: sh exists). */
export const loginShell = argv => ["sh", "-c", LOGIN_SHELL_SCRIPT, "sh", ...argv];

/** The folder inside the sandbox for its first workspace (mount guest path). */
export function sandboxFolder(sandbox) {
  for (const m of sandbox?.mounts ?? []) {
    const p = parseMount(m);
    if (p?.guest) return p.guest;
  }
  const w = sandbox?.workspaces?.[0];
  // Without a mount list, sbx mounts a workspace at the same path (Linux/macOS hosts).
  return typeof w === "string" && w.startsWith("/") ? w : null;
}

/**
 * Where to open: an existing space on that machine in that folder (reuse), or
 * a new one. spaces: herdr spaces(). Returns {space} or {space: null}.
 */
export function findSpace(spaces, machine, folder) {
  const onMachine = (spaces ?? []).filter(s => s.machine === machine);
  return { space: onMachine.find(s => folder && s.folder === folder) ?? null, others: onMachine.length };
}

const sameKind = (x, key) => !!key && (x?.program?.key === key || x?.app === key || x?.agent === key || (key === "claude" && x?.app === "claude-code"));

/**
 * An agent of this kind already open (focus it instead of starting another), as
 * {address, how}: "agent" (it reports a status, in that space) or "terminal" (a live
 * terminal on the machine whose program is that agent; agents that haven't
 * reported yet, e.g. at a sign-in screen, appear only in terminals()).
 */
export function findAgent(agents, spaceId, key, terminals = [], machine = null) {
  const a = (agents ?? []).find(x => x.space === spaceId && sameKind(x, key));
  if (a) return { address: a.address, how: "agent" };
  const t = machine ? (terminals ?? []).find(x => typeof x?.address === "string" && x.address.startsWith(machine + "/") && x.state === "live" && sameKind(x, key)) : null;
  return t ? { address: t.address, how: "terminal" } : null;
}
