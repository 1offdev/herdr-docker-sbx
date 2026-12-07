// Optional keyboard shortcut for the panel (installer --add-shortcut). Pure.
// Herdr's guidance for a mod's keys: merge into the person's keys.json, add only what is missing
// and never replace a key they already use. Note: any edit makes keys.json "theirs" for Herdr
// (later releases' new default shortcuts are then not added automatically), so this is opt-in.

export const ACTION = "mod.open:docker-sbx";

// Same modifiers as the person's command-palette shortcut, letter D: ctrl-shift-p → ctrl-shift-d.
export function chooseKey(keys, platform) {
  const global = keys?.global ?? {};
  const palette = Object.entries(global).find(([, v]) => v === "app.palette")?.[0];
  if (palette && /-p$/.test(palette)) return palette.replace(/-p$/, "-d");
  return platform === "darwin" ? "cmd-shift-d" : "ctrl-shift-d";
}

/** Returns { keys, key } with the binding added, or { skip, reason, key }. */
export function addShortcut(keys, platform) {
  if (!keys || typeof keys !== "object" || Array.isArray(keys)) return { skip: true, reason: "no-keys-file" };
  const key = chooseKey(keys, platform);
  const global = keys.global ?? {};
  const existing = Object.entries(global).find(([, v]) => v === ACTION);
  if (existing) return { skip: true, reason: "already", key: existing[0] };
  if (key in global) return { skip: true, reason: "taken", key, by: global[key] };
  return { keys: { ...keys, global: { ...global, [key]: ACTION } }, key };
}

/** Removes only bindings whose action is exactly ours. Returns { keys, removed: [key...] }. */
export function removeShortcut(keys) {
  const global = keys?.global ?? {};
  const removed = Object.keys(global).filter(k => global[k] === ACTION);
  if (!removed.length) return { keys, removed };
  const next = Object.fromEntries(Object.entries(global).filter(([, v]) => v !== ACTION));
  return { keys: { ...keys, global: next }, removed };
}
