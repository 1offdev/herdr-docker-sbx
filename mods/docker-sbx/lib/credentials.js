// Missing agent credentials (0.4.0, seen on Windows): a new Codex sandbox starts signed out
// when Docker Sandboxes holds no OpenAI credential. That is Docker's credential store, not the
// Herdr environment problem fixed in 0.2.2, and the panel says which one it is.
// Pure: reads sbx's own signals, never a credential.
//
// Signals (sbx 0.55, verified on Linux with a disposable codex sandbox):
// - `sbx create` prints "warning: no OpenAI credentials available; codex will start logged-out. …"
//   followed by "  try: sbx secret set openai --oauth" / "   or: sbx secret set openai".
// - `sbx inspect --json` has "auth_mode": "none · openai" for that sandbox.

import { serviceSecretArgv } from "./secrets.js";

const SERVICE = /^[a-z0-9][a-z0-9-]{0,30}$/;

/** "none · openai" → { configured: false, service: "openai" }; anything else → configured or unknown. */
export function parseAuthMode(v) {
  const s = String(v ?? "").trim();
  if (!s) return { configured: null, service: null, raw: null };
  const [mode, service] = s.split(/\s*·\s*/);
  const svc = SERVICE.test(service ?? "") ? service : null;
  return { configured: mode === "none" ? false : true, mode: mode || null, service: svc, raw: s.slice(0, 80) };
}

/**
 * sbx create's credential warning → { agent, service, message, suggestions: [argv…] } or null.
 * Suggestions are only sbx commands the panel itself could build (secret set <service> [--oauth]).
 */
export function createCredentialWarning(output, { services = [] } = {}) {
  const text = String(output ?? "");
  const m = /warning:\s*no ([A-Za-z0-9 ._-]{1,40}?) credentials available;\s*([a-z0-9-]+) will start logged-out/i.exec(text);
  if (!m) return null;
  const suggestions = [];
  for (const line of text.split(/\r?\n/)) {
    const t = /^\s*(?:try|or):\s*sbx secret set ([a-z0-9-]+)( --oauth)?\s*$/.exec(line);
    if (!t) continue;
    const b = serviceSecretArgv({ service: t[1], scope: "global", mode: t[2] ? "oauth" : "prompt" }, { services: services.length ? services : [t[1]] });
    if (b.argv) suggestions.push({ argv: b.argv, oauth: !!t[2], service: t[1] });
  }
  const service = suggestions[0]?.service ?? null;
  return { provider: m[1], agent: m[2], service, suggestions, message: firstSentences(text.slice(m.index), 2) };
}

function firstSentences(s, n) {
  const line = s.split(/\r?\n/)[0].replace(/^warning:\s*/i, "");
  return line.split(/(?<=[.;])\s+/).slice(0, n + 1).join(" ").slice(0, 400);
}

/** What the panel says, and offers, for a sandbox without credentials. */
export function credentialAdvice({ agent, service, sandbox, suggestions = [] }) {
  const svc = service ?? "the provider";
  const lines = [
    `Docker Sandboxes holds no ${svc} credential, so ${agent ?? "the agent"} in ${sandbox} starts signed out.`,
    "This is a missing credential, not a problem with Docker's environment in Herdr: Check sign-in state can be healthy while the agent asks you to sign in.",
  ];
  const actions = suggestions.map(s => ({
    id: s.oauth ? "cred-oauth" : "cred-key",
    label: s.oauth ? `Sign in for every sandbox (sbx secret set ${s.service} --oauth)…` : `Store an API key (sbx secret set ${s.service})…`,
    argv: s.argv,
  }));
  if (agent === "codex") lines.push("Or sign in only inside this sandbox: open a shell there and run codex login (device code). That sign-in stays in this sandbox, so every new codex sandbox starts signed out again.");
  // Observed (sbx 0.55, dummy key): sbx "Applied global secret to existing sandboxes" and auth_mode
  // changed at once, but Codex in that sandbox still reported "Not logged in"; sbx's own advice is
  // to set credentials before creating. So the panel promises no more than that.
  lines.push("sbx applies a new global credential to existing sandboxes. Open a new agent session afterwards; if the agent still says it isn't signed in, create a new sandbox (sbx's advice is to set credentials before creating).");
  return { lines, actions };
}
