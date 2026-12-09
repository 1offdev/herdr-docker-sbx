// Docker Sandboxes button. Pure: no "herdr" import.
//
// Herdr Desktop 0.1.20 has no toolbar slot for other mods: the shipped layouts' top-right buttons
// (sheet-tabs) are fixed to Files and Changes, and Herdr's own layouts are read-only (`layout.set`
// accepts only click/look fields on them; an edited shipped file is moved aside on the next start).
// The supported way to put a mod in the window is a block in a layout the person owns. The button
// is a *floating block* (AGENTS.md "Floating blocks"): it sits over the layout's root, people can
// drag it to another edge, and Herdr remembers where. Adding it is opt-in, only to a personal
// layout (one the person wrote or duplicated), and removing it takes out exactly what was added.

export const BUTTON_ID = "docker-sbx-button";
export const SHIPPED_LAYOUTS = Object.freeze(["main", "terminals", "win98"]); // Herdr Desktop 0.1.20
export const BUTTON_BLOCK = Object.freeze({ id: BUTTON_ID, content: { mod: "docker-sbx", props: { part: "button" } }, edge: "bottom", align: "end" });
export const HIDDEN_KEY = "docker-sbx.button.hidden";      // shared(): every copy re-renders when it changes
export const APPROVALS_KEY = "docker-sbx.approvals";      // shared(): {count, at} from the last check

export const validLayoutName = n => typeof n === "string" && /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/.test(n) && !n.includes("..");
export const isShipped = (name, layout) => SHIPPED_LAYOUTS.includes(name) && !layout?.cloned_from;

const isOurs = f => f && f.id === BUTTON_ID && f.content?.mod === "docker-sbx";

/** Whether a layout (parsed JSON) has the button anywhere on its root. */
export const hasButton = layout => !!(Array.isArray(layout?.floating) && layout.floating.some(isOurs));

/**
 * Adds the button to a personal layout's root. → { layout, added } or { refused: reason }.
 * Never touches anything else in the file; refuses Herdr's own layouts and odd shapes.
 */
export function addButton(name, layout) {
  if (!validLayoutName(name)) return { refused: "That isn't a layout name." };
  if (!layout || typeof layout !== "object" || Array.isArray(layout)) return { refused: "The layout file isn't a layout (not a JSON object)." };
  if (isShipped(name, layout)) return { refused: `"${name}" is one of Herdr's own layouts, which are read-only. Duplicate it first (a duplicate no longer gets Herdr's updates to that layout).` };
  if (layout.floating !== undefined && !Array.isArray(layout.floating)) return { refused: "The layout's floating list has an unexpected shape; nothing was changed." };
  if (hasButton(layout)) return { layout, added: false };
  if ((layout.floating ?? []).some(f => f?.id === BUTTON_ID)) return { refused: `The layout already has a block named ${BUTTON_ID} that isn't this mod's; nothing was changed.` };
  return { layout: { ...layout, floating: [...(layout.floating ?? []), JSON.parse(JSON.stringify(BUTTON_BLOCK))] }, added: true };
}

/** Removes only the block this mod added. → { layout, removed } */
export function removeButton(layout) {
  if (!hasButton(layout)) return { layout, removed: false };
  const floating = layout.floating.filter(f => !isOurs(f));
  const next = { ...layout };
  if (floating.length) next.floating = floating; else delete next.floating;
  return { layout: next, removed: true };
}

// ---- 0.4.0: the button in the tab bar row (preferred over floating) -------------------------
//
// Still no toolbar slot for mods in Desktop 0.1.20 (re-verified 2026-12-07: sheet-tabs draws only
// Files/Changes and, where the system draws none, the window buttons). A personal layout can hold
// any block, so the tab bar's block (content.mod "sheet-tabs" or "tabs") is wrapped in a row with a
// small fixed-width block for this mod beside it. The side avoids what Herdr draws there: on
// macOS the traffic lights sit at the left (sheet-tabs pads for them), so the button goes right,
// after Files/Changes; on Windows and Linux the window buttons sit at the right, so it goes left.
// Removal unwraps the row and restores the tab block's size exactly; nothing else is touched.

export const TOOLBAR_ID = "docker-sbx-toolbar";
export const TOOLBAR_ROW_ID = "docker-sbx-tabs-row";
export const TOOLBAR_PX = 40;
const TAB_MODS = ["sheet-tabs", "tabs"];

const isToolbarBlock = n => n && n.id === TOOLBAR_ID && n.content?.mod === "docker-sbx";
const isToolbarRow = n => n && n.id === TOOLBAR_ROW_ID && n.type === "row" && Array.isArray(n.children) && n.children.some(isToolbarBlock);

/** Walk the layout tree: calls visit(node, parent, index) depth first. */
function walk(node, visit, parent = null, index = -1) {
  if (!node || typeof node !== "object") return;
  visit(node, parent, index);
  if (Array.isArray(node.children)) node.children.forEach((c, i) => walk(c, visit, node, i));
}

function find(layout, pred) {
  let hit = null;
  walk(layout, (n, parent, index) => { if (!hit && pred(n)) hit = { node: n, parent, index }; });
  return hit;
}

export const hasToolbar = layout => !!find(layout, isToolbarRow);

/** The tab bar block a toolbar button can sit beside, or null. */
export const findTabBar = layout => find(layout, n => n.type === "block" && TAB_MODS.includes(n.content?.mod) && n.id !== TOOLBAR_ID);

/**
 * Put the button beside the tab bar of a personal layout. platform: "darwin" → right, else left.
 * → { layout, added, side } or { refused }
 */
export function addToolbar(name, layout, platform) {
  if (!validLayoutName(name)) return { refused: "That isn't a layout name." };
  if (!layout || typeof layout !== "object" || Array.isArray(layout)) return { refused: "The layout file isn't a layout (not a JSON object)." };
  if (isShipped(name, layout)) return { refused: `"${name}" is one of Herdr's own layouts, which are read-only. Duplicate it first.` };
  if (hasToolbar(layout)) return { layout, added: false };
  if (find(layout, n => n.id === TOOLBAR_ID || n.id === TOOLBAR_ROW_ID)) return { refused: "The layout already has a block with this mod's id that isn't this mod's; nothing was changed." };
  const next = JSON.parse(JSON.stringify(layout));
  const tab = findTabBar(next);
  if (!tab || !tab.parent) return { refused: "This layout has no tab bar block (sheet-tabs or tabs) to sit beside. Use the floating button instead." };
  const side = platform === "darwin" ? "right" : "left";
  const T = tab.node;
  const block = { id: TOOLBAR_ID, type: "block", size: { px: TOOLBAR_PX }, ...(T.window_drag ? { window_drag: true } : {}), content: { mod: "docker-sbx", props: { part: "toolbar", side } } };
  const row = { id: TOOLBAR_ROW_ID, type: "row", ...(T.size ? { size: T.size } : {}), ...(T.window_drag ? { window_drag: true } : {}), resizable: false, children: [] };
  const inner = { ...T, size: { weight: 1 } };
  row.children = side === "right" ? [inner, block] : [block, inner];
  tab.parent.children[tab.index] = row;
  return { layout: next, added: true, side };
}

/** Undo addToolbar: the tab block back in place with its original size. → { layout, removed } */
export function removeToolbar(layout) {
  const hit = find(layout, isToolbarRow);
  if (!hit || !hit.parent) return { layout, removed: false };
  const next = JSON.parse(JSON.stringify(layout));
  const h = find(next, isToolbarRow);
  const rest = h.node.children.filter(c => !isToolbarBlock(c));
  let replacement;
  if (rest.length === 1) {
    replacement = { ...rest[0] };
    if (h.node.size) replacement.size = h.node.size; else delete replacement.size;
  } else {
    // Someone put more into our row: keep it, only take our block out.
    replacement = { ...h.node, children: rest };
  }
  h.parent.children.splice(h.index, 1, replacement);
  return { layout: next, removed: true };
}

/** Floating fallback placements, away from the controls Herdr draws (tab bar, sidebar foot, pane headers). */
export const PLACEMENTS = Object.freeze({
  "bottom-end": { edge: "bottom", align: "end", label: "Bottom right" },
  "bottom-center": { edge: "bottom", align: "center", label: "Bottom middle" },
  "right-center": { edge: "right", align: "center", label: "Right edge" },
  "left-end": { edge: "left", align: "end", label: "Left edge, low" },
});

export function placementOf(layout) {
  const f = (layout?.floating ?? []).find(isOurs);
  if (!f) return null;
  return Object.entries(PLACEMENTS).find(([, p]) => p.edge === f.edge && p.align === f.align)?.[0] ?? "custom";
}

/** Move only this mod's floating block. → { layout, changed } */
export function setPlacement(layout, key) {
  const p = PLACEMENTS[key];
  if (!p || !hasButton(layout)) return { layout, changed: false };
  return { layout: { ...layout, floating: layout.floating.map(f => (isOurs(f) ? { ...f, edge: p.edge, align: p.align } : f)) }, changed: true };
}

/** Layout JSON as Herdr writes it (2 spaces, final newline). */
export const formatLayout = layout => JSON.stringify(layout, null, 2) + "\n";

/** The badge on the button: the exact number of pending approvals (not ignored), or nothing. */
export function buttonBadge(count) {
  const n = Number.isInteger(count) && count > 0 ? count : 0;
  return n ? String(n) : null;
}

/** Tooltip: names the mod and, when known, what waits. */
export function buttonTooltip(count) {
  const n = Number.isInteger(count) && count > 0 ? count : 0;
  return n ? `Docker Sandboxes: ${n} network approval${n === 1 ? "" : "s"} waiting` : "Docker Sandboxes";
}
