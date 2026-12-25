// Network approval preferences every copy of the mod reads: the panel, the Docker Sandboxes button
// and the tab bar button, in every window. Herdr keeps localStorage per mod *and props*, and each of
// those copies has different props, so a button can't read the panel's storage: before 0.4.1 the
// badge counted requests on the panel's ignore list. These preferences live in a file instead:
// <appHome>/data/docker-sbx/network.json (the installer keeps it across upgrades). Nothing in it is
// sensitive: ignore entries (host patterns, ports, sandbox names) and the alert switches.
// Pure: parsing, formatting and "which approvals are new"; the views do the I/O.

import { normalizeIgnore } from "./netfilter.js";

export const NET_PREFS_FILE = "data/docker-sbx/network.json";
export const SEEN_KEY = "docker-sbx.approvals.seen";   // shared(): ids of the pending approvals already seen
export const OPEN_NETWORK_KEY = "docker-sbx.open.network"; // shared(): the next panel opens on Network (alert clicked)
// toast: the approval popup. tellAgent: its "tell the agent" box when allowing (remembered).
export const DEFAULT_ALERTS = Object.freeze({ chime: false, toast: false, tellAgent: true });
const cleanAlerts = a => ({ chime: a?.chime === true, toast: a?.toast === true, tellAgent: a?.tellAgent !== false });

export const netPrefsPath = appHome => String(appHome).replace(/[\\/]+$/, "") + "/" + NET_PREFS_FILE;

/** The file's text (or null when missing) → { found, ignore, alerts }. Malformed parts fall back to defaults. */
export function parseNetPrefs(text) {
  let d = null;
  try { d = typeof text === "string" && text.trim() ? JSON.parse(text) : null; } catch { d = null; }
  const ok = d && typeof d === "object" && !Array.isArray(d);
  const a = ok && d.alerts && typeof d.alerts === "object" ? d.alerts : {};
  return {
    found: !!ok,
    ignore: ok ? normalizeIgnore(Array.isArray(d.ignore) ? d.ignore : []) : [],
    alerts: cleanAlerts(a),
  };
}

export function formatNetPrefs({ ignore, alerts }) {
  return JSON.stringify({ version: 1, ignore: normalizeIgnore(ignore ?? []), alerts: cleanAlerts({ ...DEFAULT_ALERTS, ...(alerts ?? {}) }) }, null, 2) + "\n";
}

/**
 * Which pending approvals are new since the last look. `seen` is the shared list of ids, or not an
 * array the first time after Herdr starts: then nothing counts as new (no alert for requests that
 * were already waiting). An id that leaves the queue (answered, dismissed) and comes back is new again.
 * → { seen: ids now pending, fresh: approvals not seen before, changed: whether seen differs }
 */
export function newApprovals(seen, visible) {
  const list = (visible ?? []).filter(a => a && typeof a.id === "string" && a.id);
  const ids = [...new Set(list.map(a => a.id))].sort();
  if (!Array.isArray(seen)) return { seen: ids, fresh: [], changed: true };
  const before = new Set(seen);
  const fresh = list.filter((a, i) => !before.has(a.id) && list.findIndex(b => b.id === a.id) === i);
  const changed = ids.length !== seen.length || ids.some(id => !before.has(id));
  return { seen: ids, fresh, changed };
}

/** Herdr's plain notification, used when the popup (views/popup.js) can't open: names the first destination and sandbox, counts the rest. */
export function alertMessage(fresh, pending) {
  const f = fresh?.[0];
  if (!f) return null;
  const where = [f.title || "a destination", f.sandbox ? `from ${f.sandbox}` : ""].filter(Boolean).join(" ");
  const more = fresh.length > 1 ? ` and ${fresh.length - 1} more` : "";
  const n = Number.isInteger(pending) && pending > 0 ? pending : fresh.length;
  return {
    title: n === 1 ? "Network approval waiting" : `${n} network approvals waiting`,
    body: `${where}${more}. Open Docker Sandboxes › Network to allow or dismiss.`,
  };
}
