// Docker Sandboxes secrets. Pure: no "herdr" import.
//
// The panel never sees, holds or sends a secret value:
// - Listing: `sbx secret ls --json`. sbx 0.55 includes a partly masked `secret` field for custom
//   secrets (its first and last characters, observed on Linux). parseSecrets() drops that field
//   and keeps only metadata.
// - Setting: Herdr's exec() can't write to a program's standard input, so the panel never collects
//   a value in a form (that would put it in argv). It opens a terminal on this computer running
//   sbx's own command without a value: sbx asks "Enter secret:" without echoing (verified with a
//   pseudo-terminal on Linux), or runs its OAuth flow. Command and reference sources
//   (--command, --ref) store a source, not a value.
// - Output: sbx prints the partly masked value on removal too ("hds-du******...******-123"), so any
//   output the panel shows goes through cleanSecretOutput().
//
// Propagation (docs.docker.com/ai/sandboxes/configuration/credentials): service secrets take effect
// in existing local sandboxes without a restart; sandbox-scoped ones win over global ones. A custom
// secret's proxy substitution applies to running sandboxes, but its placeholder environment
// variable only reaches sandboxes or sessions started afterwards (sbx says so when you set it).

import { validSandboxName } from "./sbx.js";
import { redactText } from "./redact.js";

const asJson = t => (typeof t === "string" ? (t.trim() ? JSON.parse(t) : null) : t);

/** Service names from `sbx secret set --help` ("Available services: a, b, c"). */
export function servicesFromHelp(text) {
  const m = /Available services:\s*([^\n]+)/.exec(String(text ?? ""));
  return m ? m[1].split(",").map(s => s.trim()).filter(s => /^[a-z0-9][a-z0-9-]*$/.test(s)) : [];
}

/**
 * `sbx secret ls --json` → [{ kind: "service"|"custom"|"registry"|"mcp", label, scope, sandbox, service,
 * hosts, env, placeholder, source, configured }]. No value or partial value is kept.
 */
export function parseSecrets(text) {
  const d = asJson(text) ?? {};
  const out = [];
  const scopeOf = s => (s.sandbox || (typeof s.scope === "string" && s.scope !== "global" && s.scope !== "(global)" && s.scope !== "all") ? "sandbox" : "global");
  const sandboxOf = s => s.sandbox ?? (typeof s.scope === "string" && !["global", "(global)", "all"].includes(s.scope) ? s.scope : null);
  for (const s of Array.isArray(d.secrets) ? d.secrets : []) {
    if (!s || typeof s !== "object") continue;
    const service = String(s.service ?? s.name ?? "");
    const kind = s.registry || s.type === "registry" ? "registry" : /^mcp:/.test(service) ? "mcp" : "service";
    out.push({
      kind, label: kind === "registry" ? `registry ${s.registry ?? service}` : service, service, scope: scopeOf(s), sandbox: sandboxOf(s),
      hosts: Array.isArray(s.targets) ? s.targets.map(String) : s.registry ? [String(s.registry)] : [], env: s.env ?? s.env_var ?? null,
      placeholder: null, source: s.source ?? s.kind ?? (s.oauth ? "oauth" : s.ref ? "reference" : s.command ? "command" : null),
      allSandboxes: !!s.all_sandboxes, configured: true,
    });
  }
  for (const s of Array.isArray(d.custom_secrets) ? d.custom_secrets : []) {
    if (!s || typeof s !== "object") continue;
    out.push({
      kind: "custom", label: s.env ? `${s.env} → ${(s.targets ?? []).join(", ")}` : (s.targets ?? []).join(", "), service: null,
      scope: scopeOf(s), sandbox: sandboxOf(s), hosts: Array.isArray(s.targets) ? s.targets.map(String) : [], env: s.env ?? null,
      // The placeholder is what the sandbox sees in place of the value; it isn't the secret.
      placeholder: typeof s.placeholder === "string" ? s.placeholder : null,
      headers: Array.isArray(s.headers) ? s.headers.map(String) : null,
      // sbx 0.55: kind "command" with the command's text in `source`; neither field for a stored value.
      source: s.kind ?? s.source ?? (s.command ? "command" : s.ref ? "reference" : "value"),
      command: s.kind === "command" && typeof s.source === "string" ? redactText(s.source).slice(0, 400) : null,
      configured: true,
    });
  }
  return {
    secrets: out,
    shadowed: Array.isArray(d.shadowed_services) ? d.shadowed_services.map(x => String(x?.service ?? x)) : [],
    envOnly: Number(d.env_only_count ?? 0) || 0,
  };
}

/** Removes anything that could be (part of) a value from sbx's secret command output. */
export function cleanSecretOutput(text) {
  return String(text ?? "").split(/\r?\n/)
    .filter(l => !/\*{3,}|•{3,}/.test(l))                 // masked or partly masked values
    .filter(l => !/\b(value|token|password|secret)\s*[:=]/i.test(l))
    .map(l => l.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "").trimEnd())
    .filter(Boolean).join("\n");
}

const HOST = /^(?:\*\*?\.)?(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$|^\d{1,3}(?:\.\d{1,3}){3}$/;
const ENV = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const HEADER = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;

/**
 * The terminal command that stores a custom secret. o = { scope: "global"|"sandbox", sandbox, hosts:
 * [..], env, headers: [..], source: "prompt"|"command"|"ref", command, ref }. The value never
 * appears: with source "prompt", sbx asks for it without echo.
 * → { errors, warnings, argv }
 */
export function customSecretArgv(o, { validSandbox = validSandboxName } = {}) {
  const errors = [], warnings = [];
  const hosts = (o.hosts ?? []).map(h => String(h).trim()).filter(Boolean);
  if (!hosts.length) errors.push("Give at least one target host.");
  for (const h of hosts) if (!HOST.test(h)) errors.push(`${h}: a host, IP address or wildcard such as *.example.com.`);
  if (hosts.some(h => h === "**" || /^\*\*?\.[a-z]{2,}$/i.test(h))) errors.push("A wildcard over a whole top-level domain would send the secret to every site there.");
  const env = String(o.env ?? "").trim();
  if (env && !ENV.test(env)) errors.push("Environment variable names: letters, digits and _, not starting with a digit.");
  if (env && /^(PATH|HOME|SHELL|USER|HTTPS?_PROXY|https?_proxy|NO_PROXY|no_proxy|SSL_CERT_FILE|CODEX_HOME|BASH_ENV|LD_PRELOAD|LD_LIBRARY_PATH)$/.test(env)) errors.push(`${env} is used by the sandbox itself; choose another name.`);
  const headers = (o.headers ?? []).map(h => String(h).trim()).filter(Boolean);
  for (const h of headers) if (!HEADER.test(h)) errors.push(`${h}: not a header name.`);
  if (o.scope === "sandbox" && !(o.sandbox && validSandbox(o.sandbox))) errors.push("Choose the sandbox.");
  const a = ["secret", "set-custom"];
  if (o.scope === "sandbox") a.push("--sandbox", o.sandbox);
  for (const h of hosts) a.push("--host", h);
  if (env) a.push("--env", env);
  for (const h of headers) a.push("--header", h);
  if (o.source === "command") {
    const c = String(o.command ?? "").trim();
    if (!c) errors.push("Enter the command that prints the secret.");
    else if (/[\x00-\x1f]/.test(c)) errors.push("The command contains control characters.");
    else warnings.push("sbx runs this command on this computer, with your permissions, whenever it refreshes the secret. Use an absolute path outside any folder a sandbox mounts.");
    a.push("--command", c);
  } else if (o.source === "ref") {
    const r = String(o.ref ?? "").trim();
    if (!/^(op:\/\/\S+|arn:aws:secretsmanager:\S+)$/.test(r)) errors.push("A 1Password op:// reference or an AWS Secrets Manager ARN.");
    a.push("--ref", r);
  }
  if (!env) warnings.push("Without an environment variable, agents only get the secret where they send the placeholder themselves.");
  return { errors, warnings, argv: errors.length ? null : a };
}

/** The terminal command that stores a service secret (sbx prompts, or runs its OAuth flow). */
export function serviceSecretArgv({ service, scope, sandbox, mode = "prompt", command, ref }, { services = [], validSandbox = validSandboxName } = {}) {
  const errors = [];
  if (!services.includes(service)) errors.push("Choose a service this sbx supports.");
  if (scope === "sandbox" && !(sandbox && validSandbox(sandbox))) errors.push("Choose the sandbox.");
  const a = ["secret", "set", service];
  if (scope === "sandbox") a.push("--sandbox", sandbox);
  if (mode === "oauth") {
    // sbx 0.55 help: "--oauth … (openai/global only)" for local secrets.
    if (service !== "openai" || scope === "sandbox") errors.push("sbx offers sign-in (OAuth) only for openai, as a global secret.");
    a.push("--oauth");
  }
  else if (mode === "command") { const c = String(command ?? "").trim(); if (!c || /[\x00-\x1f]/.test(c)) errors.push("Enter the command."); a.push("--command", c); }
  else if (mode === "ref") { const r = String(ref ?? "").trim(); if (!/^(op:\/\/\S+|arn:aws:secretsmanager:\S+)$/.test(r)) errors.push("A 1Password op:// reference or an AWS Secrets Manager ARN."); a.push("--ref", r); }
  return { errors, argv: errors.length ? null : a };
}

/** One line describing a secret without any value: what it is, where it applies, where it comes from. */
export function describeSecret(s) {
  const where = s.scope === "sandbox" ? `only ${s.sandbox}` : "every sandbox";
  const src = { prompt: "typed in", value: "stored value", oauth: "sign-in (OAuth)", command: "a command on this computer", reference: "a 1Password/AWS reference", ref: "a 1Password/AWS reference" }[s.source] ?? s.source ?? null;
  if (s.kind === "custom") return [`Sent to ${s.hosts.join(", ") || "?"}`, s.env ? `${s.env} holds the placeholder` : "no environment variable", s.headers?.length ? `headers ${s.headers.join(", ")}` : null, where, src].filter(Boolean).join(" · ");
  if (s.kind === "registry") return [`Image pulls from ${s.hosts[0] ?? "?"}`, s.allSandboxes ? "also injected into new sandboxes" : "this computer only"].join(" · ");
  return [`${s.service} service`, where, src].filter(Boolean).join(" · ");
}

/** Removal argv (after the panel's confirmation; -f skips sbx's own prompt). */
export function removeSecretArgv(s) {
  if (s.scope === "sandbox" && s.sandbox && !validSandboxName(s.sandbox)) throw new Error("invalid sandbox name");
  if (s.kind === "custom") {
    if (!/^[A-Za-z0-9._{}+/=][A-Za-z0-9._{}+/=-]{3,255}$/.test(s.placeholder ?? "")) throw new Error("no placeholder");
    return ["--no-input", "secret", "rm", "--placeholder", s.placeholder, ...(s.scope === "sandbox" && s.sandbox ? ["--sandbox", s.sandbox] : []), "-f"];
  }
  if (s.kind === "registry") return ["--no-input", "secret", "rm", "--registry", s.hosts[0], ...(s.allSandboxes ? ["--all-sandboxes"] : []), "-f"];
  if (!/^[a-z0-9][a-z0-9:_.-]*$/i.test(s.service)) throw new Error("invalid service");
  return ["--no-input", "secret", "rm", s.service, ...(s.scope === "sandbox" && s.sandbox ? ["--sandbox", s.sandbox] : []), "-f"];
}

/** What a change reaches, per kind (for the panel's notes). */
export function propagation(kind) {
  // Observed with sbx 0.55: sbx "applied secret updates" to running sandboxes, the placeholder variable
  // was set in a sandbox created afterwards, and not in an existing one, even after stop and start.
  if (kind === "custom") return "Docker applies it to running sandboxes for requests to the target hosts. The environment variable with its placeholder is set only in sandboxes created afterwards; in an existing sandbox, set the variable to the placeholder yourself (restarting doesn't add it).";
  if (kind === "registry") return "Used for image pulls on this computer; injected into sandboxes only with --all-sandboxes (new sandboxes) or --sandbox.";
  if (kind === "mcp") return "Used by the MCP gateway on this computer; never injected into sandboxes.";
  return "Takes effect in existing sandboxes without a restart; a sandbox's own secret wins over a global one.";
}

/** Custom-secret environment names (not values) for the environment check (lib/sandboxenv.js). */
export const customEnvNames = list => [...new Set((list ?? []).filter(s => s.kind === "custom" && s.env && ENV.test(s.env)).map(s => s.env))];
