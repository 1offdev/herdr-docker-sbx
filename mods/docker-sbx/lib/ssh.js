// SSH preflight for Docker's managed endpoint, without connecting:
// `ssh -G <name>.sbx` prints the effective client configuration.
// Pure; the mod runs the argv through herdr's exec().

import { sshHost } from "./sbx.js";

export const sshArgs = {
  // -G: print the configuration and exit (no connection, no prompt).
  config: sandbox => ["-G", sshHost(sandbox)],
};

/** `ssh -G` output → lowercase keyword map (first value wins, as in ssh). */
export function parseSshConfig(text) {
  const out = Object.create(null);
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const m = /^([A-Za-z][A-Za-z0-9]*)\s+(.*)$/.exec(line.trim());
    if (m && !(m[1].toLowerCase() in out)) out[m[1].toLowerCase()] = m[2].trim();
  }
  return out;
}

/**
 * Is <name>.sbx routed through Docker Sandboxes, and is anything unsafe set?
 * sbx 0.55 writes `ProxyCommand "<sbx>" ssh proxy '%n'` (older builds an
 * `ssh-connect` helper), plus IdentityAgent none and no ControlMaster.
 */
export function assessSshConfig(config) {
  const proxy = config.proxycommand ?? "";
  const configured = /\bsbx(?:\.exe)?["']?\s+(?:ssh\s+proxy|ssh-connect)\b/i.test(proxy);
  const warnings = [];
  if (configured && String(config.forwardagent ?? "no").toLowerCase() !== "no") {
    warnings.push({ code: "ssh-forward-agent", text: "SSH agent forwarding is on for *.sbx hosts. Your host SSH keys would be usable from inside the sandbox. Turn ForwardAgent off for *.sbx in ~/.ssh/config." });
  }
  if (configured && /^(yes|auto|autoask|ask)$/i.test(config.controlmaster ?? "")) {
    warnings.push({ code: "ssh-control-master", text: "A shared SSH connection (ControlMaster) is configured for *.sbx hosts. It can keep a connection to the sandbox open after Herdr forgets it." });
  }
  if (configured && String(config.forwardx11 ?? "no").toLowerCase() === "yes") {
    warnings.push({ code: "ssh-forward-x11", text: "X11 forwarding is on for *.sbx hosts." });
  }
  return { configured, proxy, warnings };
}
