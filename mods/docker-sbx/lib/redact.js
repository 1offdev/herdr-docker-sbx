// Redaction for anything the mod shows, copies or reports: diagnostics,
// command output, error messages. Patterns follow an earlier Rust implementation.
// Pure; no "herdr" import.

export const MASK = "••••••";

const PATTERNS = [
  [/(authorization\s*[:=]\s*)(bearer|basic|token)\s+[A-Za-z0-9._~+/=-]{6,}/gi, `$1$2 ${MASK}`],
  [/\bbearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, `Bearer ${MASK}`],
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/g, `sk-${MASK}`],
  [/\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{16,}/g, `gh_${MASK}`],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, `xox-${MASK}`],
  [/\bAKIA[0-9A-Z]{16}\b/g, `AKIA${MASK}`],
  [/\bdckr_pat_[A-Za-z0-9_-]{10,}/g, `dckr_pat_${MASK}`],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}/g, `<jwt ${MASK}>`],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, `<private key ${MASK}>`],
  // key=value / "key": "value" where the key names a secret.
  [/("?(?:[A-Za-z0-9_]*?(?:api[_-]?key|secret|token|password|passwd|client_secret|access_key|refresh_token|credential|cookie)[A-Za-z0-9_]*)"?\s*[:=]\s*"?)([^\s",}]{4,})/gi, `$1${MASK}`],
  // user:password@ in URLs.
  [/(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, `$1$2:${MASK}@`],
];

/** Masks token-shaped values and secret-named key/value pairs. */
export function redactText(text) {
  let out = String(text ?? "");
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
  return out;
}

/** Replaces the user's home folder with "~" (forward or back slashes, any case on Windows). */
export function shortenHome(text, home) {
  let out = String(text ?? "");
  if (!home || home.length < 2) return out;
  const variants = new Set([home, home.replace(/\\/g, "/"), home.replace(/\//g, "\\")]);
  for (const h of variants) {
    const escaped = h.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(escaped + "(?=$|[\\\\/\\s\"':,)])", /^[A-Za-z]:/.test(h) ? "gi" : "g"), "~");
  }
  return out;
}

/** Strips control characters (ANSI escapes, NUL, BEL) and clips untrusted text for display. */
export function cleanForDisplay(text, max = 400) {
  const s = String(text ?? "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

/** Everything a person or a report sees passes through this. */
export function safeText(text, { home, max = 400 } = {}) {
  return cleanForDisplay(shortenHome(redactText(text), home), max);
}

/** Environment *names* only: values never leave this function. */
export function envNames(env) {
  return Object.keys(env ?? {}).sort();
}
