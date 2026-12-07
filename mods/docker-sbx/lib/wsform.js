// Workspace state of the New sandbox / Duplicate form, kept consistent with the
// current input (pure; the view in views/create.js calls these).
//
// - A check result belongs to exactly one path, and only the newest check of that path counts
//   (out-of-order answers are dropped).
// - Errors about a workspace carry that path and disappear as soon as the field shows another path.
// - A workspace made with "Use default" follows the name; one typed or chosen by the person is kept.

/** Path comparison key: Windows paths are case-insensitive and take either slash; trailing separators never matter. */
export function pathKey(p, platform) {
  let s = String(p ?? "").trim();
  if (platform === "win32") s = s.replace(/\//g, "\\");
  s = s.length > 1 ? s.replace(/[\\/]+$/, "") : s;
  if (/^[A-Za-z]:$/.test(s)) s += "\\";
  return platform === "win32" ? s.toLowerCase() : s;
}

export const samePath = (a, b, platform) => pathKey(a, platform) === pathKey(b, platform);

/** Check results keyed by path; each check gets a ticket, and only the newest ticket's result is kept. */
export class CheckBook {
  constructor(platform) { this.platform = platform; this.seq = 0; this.latest = new Map(); this.results = new Map(); }
  /** Start a check of `path`; returns the ticket to hand to accept(). */
  begin(path) { const t = ++this.seq; this.latest.set(pathKey(path, this.platform), t); return t; }
  /** Store a result; false (and nothing stored) when a newer check of that path started meanwhile. */
  accept(path, ticket, result) {
    const k = pathKey(path, this.platform);
    if (this.latest.get(k) !== ticket) return false;
    this.results.set(k, result);
    return true;
  }
  get(path) { return this.results.get(pathKey(path, this.platform)) ?? null; }
  /** Forget what is known about a path (e.g. after creating it), so nothing old is shown meanwhile. */
  forget(path) { const k = pathKey(path, this.platform); this.results.delete(k); this.latest.set(k, ++this.seq); }
  pending(path) { const k = pathKey(path, this.platform); return this.latest.has(k) && !this.results.has(k); }
}

/**
 * Errors still valid for what the form shows now: an error with a `path` stays only while some
 * workspace field shows that path. Errors without a path (name, agent, result…) are untouched.
 */
export function currentErrors(errors, paths, platform) {
  const now = new Set(paths.filter(Boolean).map(p => pathKey(p, platform)));
  return (errors ?? []).filter(e => !e.path || now.has(pathKey(e.path, platform)));
}

/**
 * The workspace field's "follows the name" state.
 * ws = { auto: boolean, value: string|null }: auto is true after "Use default", value is what it set.
 */
export const wsInitial = () => ({ auto: false, value: null });

/** "Use default" pressed: the field now follows the name. Returns the value to put in the field. */
export function wsUseDefault(ws, suggestion) {
  ws.auto = !!suggestion; ws.value = suggestion ?? null;
  return suggestion;
}

/** The person changed the workspace field: anything other than our own value ends "follows the name". */
export function wsEdited(ws, value) {
  if (ws.auto && value !== ws.value) { ws.auto = false; ws.value = null; }
}

/** The name changed: the new value for the workspace field, or null to leave it alone. */
export function wsNameChanged(ws, current, suggestion) {
  if (!ws.auto) return null;
  if (current !== ws.value) { ws.auto = false; ws.value = null; return null; }
  if (!suggestion || suggestion === current) return null;
  ws.value = suggestion;
  return suggestion;
}

/** Whether the request about to be created still matches the form (nothing typed while checking). */
export function sameRequest(a, b, platform) {
  if (!a || !b || a.name !== b.name || a.workspaces.length !== b.workspaces.length) return false;
  return a.workspaces.every((w, i) => samePath(w.host, b.workspaces[i].host, platform) && w.readOnly === b.workspaces[i].readOnly && (w.target ?? null) === (b.workspaces[i].target ?? null));
}
