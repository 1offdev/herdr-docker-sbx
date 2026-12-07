// The panel's own settings (kept in the mod's localStorage). Pure: validation and defaults only.
// Nothing sensitive is ever stored here: no secret values, no environment values, no tokens.

import { ACTIONS, DEFAULT_GUARD } from "./paths.js";

export const SETTINGS_KEY = "settings";

export const DEFAULT_SETTINGS = Object.freeze({
  defaultWorkspace: "",            // folder new sandboxes' workspaces are suggested in ("" = none)
  guard: DEFAULT_GUARD,            // workspace protection (lib/paths.js)
  showShortcut: true,              // the Docker Sandboxes button shows where a layout has it (lib/toolbar.js; hidden state in shared())
  monitorSeconds: 10,              // network activity refresh while the Network section is shown
  monitorLimit: 200,               // entries per category asked of sbx policy log (and kept in memory)
  closeAfterLaunch: true,          // Close the panel once a session opened or was focused
});

/** Actions that open or focus a session. */
export const LAUNCH_KINDS = Object.freeze(["agent", "resume", "new-agent", "shell", "docker-agent", "agent-flow", "shell-flow", "docker-flow"]);

/**
 * Close the panel after a launch only when it fully succeeded: a session was opened or
 * focused (result.launched) with nothing left to read (no warning: e.g. the environment check
 * failed, or a focused agent predates the fix) and no follow-up asking for input (login).
 */
export function shouldClosePanel(kind, result, settings) {
  if (!settings?.closeAfterLaunch || !LAUNCH_KINDS.includes(kind)) return false;
  return !!(result?.ok && result.launched && result.level !== "warning" && result.level !== "error" && !result.followUp && !result.credentials);
}

const clampInt = (v, lo, hi, d) => (Number.isInteger(+v) && +v >= lo && +v <= hi ? +v : d);

/** Merge stored settings over the defaults, dropping anything malformed. */
export function normalizeSettings(raw) {
  const s = raw && typeof raw === "object" ? raw : {};
  const g = s.guard && typeof s.guard === "object" ? s.guard : {};
  const act = (v, d) => (ACTIONS.includes(v) ? v : d);
  const guard = {
    enabled: g.enabled !== false,
    roots: act(g.roots, DEFAULT_GUARD.roots),
    home: act(g.home, DEFAULT_GUARD.home),
    system: act(g.system, DEFAULT_GUARD.system),
    credentials: act(g.credentials, DEFAULT_GUARD.credentials),
    volumeRoots: act(g.volumeRoots, DEFAULT_GUARD.volumeRoots),
    userPaths: Array.isArray(g.userPaths) ? g.userPaths.filter(u => typeof u?.path === "string" && u.path.trim() && !/[\x00-\x1f]/.test(u.path)).slice(0, 64).map(u => ({ path: u.path.trim(), action: act(u.action, "block") })) : [],
    allowBlockOverride: g.allowBlockOverride === true,
  };
  return {
    defaultWorkspace: typeof s.defaultWorkspace === "string" && !/[\x00-\x1f]/.test(s.defaultWorkspace) ? s.defaultWorkspace.trim() : "",
    guard,
    showShortcut: s.showShortcut !== false,
    monitorSeconds: clampInt(s.monitorSeconds, 5, 300, DEFAULT_SETTINGS.monitorSeconds),
    monitorLimit: clampInt(s.monitorLimit, 20, 1000, DEFAULT_SETTINGS.monitorLimit),
    closeAfterLaunch: s.closeAfterLaunch !== false,
  };
}

/** Which guard levels are weaker than the defaults (shown as a warning in Settings). */
export function weakenedGuard(guard) {
  const out = [];
  if (!guard.enabled) out.push("workspace protection is off");
  for (const k of ["roots", "home", "system", "credentials", "volumeRoots"]) {
    if (ACTIONS.indexOf(guard[k]) < ACTIONS.indexOf(DEFAULT_GUARD[k])) out.push(`${k} → ${guard[k]}`);
  }
  if (guard.allowBlockOverride) out.push("blocked folders can be mounted after confirmation");
  return out;
}
