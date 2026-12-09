import { test } from "node:test";
import assert from "node:assert/strict";
import * as T from "../mods/docker-sbx/lib/toolbar.js";

test("button is refused on Herdr's own layouts but allowed on their duplicates", () => {
  for (const n of T.SHIPPED_LAYOUTS) assert.match(T.addButton(n, { id: "root" }).refused, /read-only/);
  const clone = { id: "root", cloned_from: { name: "main", version: "0.1.20" } };
  const r = T.addButton("main", clone);
  assert.equal(r.added, true);
  assert.equal(T.hasButton(r.layout), true);
});

test("adding keeps everything else, is idempotent, and removing restores the original", () => {
  const orig = { id: "root", type: "row", children: [{ id: "a" }], floating: [{ id: "board", content: { mod: "board" }, edge: "left" }] };
  const before = JSON.stringify(orig);
  const a = T.addButton("mine", orig);
  assert.equal(a.added, true);
  assert.equal(JSON.stringify(orig), before, "input not mutated");
  assert.deepEqual(a.layout.children, orig.children);
  assert.equal(a.layout.floating.length, 2);
  assert.equal(T.addButton("mine", a.layout).added, false);
  const r = T.removeButton(a.layout);
  assert.equal(r.removed, true);
  assert.equal(JSON.stringify(r.layout), before);
  // a layout without floating gets the key removed again
  const plain = { id: "root" };
  assert.deepEqual(T.removeButton(T.addButton("x", plain).layout).layout, plain);
});

test("foreign blocks and odd shapes are left alone", () => {
  const foreign = { id: "root", floating: [{ id: T.BUTTON_ID, content: { mod: "other" } }] };
  assert.match(T.addButton("mine", foreign).refused, /isn't this mod's/);
  assert.equal(T.removeButton(foreign).removed, false);
  assert.match(T.addButton("mine", { floating: {} }).refused, /unexpected shape/);
  assert.match(T.addButton("mine", []).refused, /not a JSON object/);
  assert.match(T.addButton("../x", {}).refused, /layout name/);
  assert.match(T.addButton("-x", {}).refused, /layout name/);
});

test("badge and tooltip", () => {
  assert.equal(T.buttonBadge(0), null);
  assert.equal(T.buttonBadge(undefined), null);
  assert.equal(T.buttonBadge(3), "3");
  assert.equal(T.buttonBadge(12), "12");
  assert.equal(T.buttonBadge(140), "140");
  assert.equal(T.buttonTooltip(0), "Docker Sandboxes");
  assert.equal(T.buttonTooltip(1), "Docker Sandboxes: 1 network approval waiting");
});

// ---- 0.4.0: tab bar placement (shipped main.json of Desktop 0.1.20 as the fixture) ----------
import { readFileSync } from "node:fs";
const MAIN = JSON.parse(readFileSync(new URL("./fixtures/herdr-app/0.1.20/layout_main.json", import.meta.url), "utf8"));
const dup = { ...MAIN, cloned_from: { name: "main", version: "0.1.20" } };
const tabsRow = l => { let hit = null; const w = (n, p) => { if (n?.id === T.TOOLBAR_ROW_ID) hit = n; (n?.children ?? []).forEach(c => w(c, n)); }; w(l); return hit; };

test("toolbar: refused on Herdr's own main, added beside sheet-tabs in a duplicate", () => {
  assert.match(T.addToolbar("main", MAIN, "win32").refused, /read-only/);
  const r = T.addToolbar("main-docker-sbx", dup, "win32");
  assert.equal(r.added, true);
  assert.equal(r.side, "left");
  const row = tabsRow(r.layout);
  assert.deepEqual(row.size, { px: 46 }, "the row takes the tab bar's height");
  assert.equal(row.window_drag, true);
  assert.equal(row.children[0].id, T.TOOLBAR_ID, "Windows/Linux: left, away from the window buttons");
  assert.equal(row.children[1].content.mod, "sheet-tabs");
  assert.deepEqual(row.children[1].size, { weight: 1 });
  assert.equal(T.findTabBar(MAIN).node.id, "tabs");
});

test("toolbar: macOS goes right, after Files/Changes (traffic lights are left)", () => {
  const r = T.addToolbar("mine", dup, "darwin");
  assert.equal(tabsRow(r.layout).children.at(-1).id, T.TOOLBAR_ID);
  assert.equal(tabsRow(r.layout).children.at(-1).content.props.side, "right");
});

test("toolbar: idempotent, removal restores the file exactly, input untouched", () => {
  const before = JSON.stringify(dup);
  const a = T.addToolbar("mine", dup, "linux");
  assert.equal(JSON.stringify(dup), before);
  assert.equal(T.addToolbar("mine", a.layout, "linux").added, false);
  assert.equal(T.hasToolbar(a.layout), true);
  const r = T.removeToolbar(a.layout);
  assert.equal(r.removed, true);
  assert.equal(JSON.stringify(r.layout), before);
  assert.equal(T.removeToolbar(dup).removed, false);
});

test("toolbar: user changes elsewhere survive removal; extra blocks in our row are kept", () => {
  const a = T.addToolbar("mine", dup, "linux").layout;
  a.theme = "graphite";
  tabsRow(a).children.push({ id: "user-thing", type: "block", content: { mod: "clock" } });
  const r = T.removeToolbar(a).layout;
  assert.equal(r.theme, "graphite");
  assert.equal(T.hasToolbar(r), false);
  assert.ok(JSON.stringify(r).includes("user-thing"));
});

test("toolbar: layouts without a tab bar, foreign ids and both forms together", () => {
  assert.match(T.addToolbar("mine", { id: "root", type: "row", children: [{ id: "x", type: "block", content: { terminal: "t" } }] }, "linux").refused, /no tab bar/);
  const foreign = JSON.parse(JSON.stringify(dup)); foreign.children.push({ id: T.TOOLBAR_ID, type: "block" });
  assert.match(T.addToolbar("mine", foreign, "linux").refused, /isn't this mod's/);
  const both = T.addButton("mine", T.addToolbar("mine", dup, "linux").layout).layout;
  const clean = T.removeToolbar(T.removeButton(both).layout).layout;
  assert.equal(JSON.stringify(clean), JSON.stringify(dup), "uninstall removes both");
});
