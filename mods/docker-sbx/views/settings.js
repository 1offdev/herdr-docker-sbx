// Settings (default workspace, workspace protection, shortcut, monitor) — mixed into the panel.
// Diagnostics follow below it in the same section (views/diagnostics.js).
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState } from "gpui-base";
import { appHome, home, keys, layouts, pickFolder, readTextFile, run, setShared, shared, writeTextFile } from "herdr";
import { ACTIONS } from "../lib/paths.js";
import { normalizeSettings, SETTINGS_KEY, weakenedGuard } from "../lib/settings.js";
import { cleanForDisplay, safeText } from "../lib/redact.js";
import { ACTION as SHORTCUT_ACTION } from "../lib/shortcut.js";
import * as TB from "../lib/toolbar.js";
import { button, card, checkbox, chip, field, statusLine, textInput } from "../ui.js";

const GUARD_ROWS = [
  ["roots", "Filesystem and drive roots"],
  ["home", "Home folder and folders holding every user's files"],
  ["system", "System folders"],
  ["credentials", "Credentials and private app data (~/.ssh, ~/.aws, keychains, ~/.codex…)"],
  ["volumeRoots", "Roots of external drives and network shares"],
];

export class SettingsView {
  loadSettings() {
    let raw = null;
    try { raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "null"); } catch { raw = null; }
    this.settings = normalizeSettings(raw);
  }

  saveSettings(next, cx) {
    this.settings = normalizeSettings(next);
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
    this.settingsSaved = Date.now();
    cx?.notify();
  }

  ensureSettingsInputs() {
    if (this.settingsInputs) return;
    this.settingsInputs = {
      defaultWorkspace: InputState.new({ placeholder: "for example ~/Developer", value: this.settings.defaultWorkspace }),
      protect: InputState.new({ placeholder: "A folder to protect" }),
    };
    this.settingsInputs.defaultWorkspace.on("blur", (_e, cx) => this.saveSettings({ ...this.settings, defaultWorkspace: this.settingsInputs.defaultWorkspace.value() }, cx));
    this.settingsInputs.defaultWorkspace.on("submit", (_e, cx) => this.saveSettings({ ...this.settings, defaultWorkspace: this.settingsInputs.defaultWorkspace.value() }, cx));
  }

  renderSettings(t, rows, stale, cx) {
    this.ensureSettingsInputs();
    const s = this.settings, g = s.guard, inp = this.settingsInputs;
    const setGuard = (patch, cx) => this.saveSettings({ ...s, guard: { ...g, ...patch } }, cx);
    const weak = weakenedGuard(g);
    const body = v_flex().id("settings").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(10).gap(10);

    body.child(card(t, "set-ws", "Workspaces", [
      field(t, "set-default-ws", "Default folder", h_flex().gap(6).items_center()
        .child(div().flex_1().min_w(0).child(textInput(t, inp.defaultWorkspace, { a11y: "Default folder for new sandbox workspaces" })))
        .child(button(t, "set-default-pick", "Choose…", (_e, cx) => cx.spawn(async cx => {
          const p = await pickFolder({ prompt: "Use as default" }).catch(() => null);
          if (p) { inp.defaultWorkspace.set_value(p); this.saveSettings({ ...this.settings, defaultWorkspace: p }, cx); }
        }))),
      { hint: "New sandbox suggests <default folder>/<sandbox name>. A folder on this computer (external drives and Windows drive letters work)." }),
    ]));

    body.child(card(t, "set-guard", "Workspace protection", [
      div().text_size(12).text_color(t.muted).child("Before creating or duplicating a sandbox, the panel follows links (symlinks, junctions) and checks every folder it would mount. Docker Sandboxes has its own checks too; this panel never turns them off."),
      checkbox(t, "guard-enabled", g.enabled, (on, cx) => setGuard({ enabled: on }, cx), "Check folders before mounting them"),
      ...GUARD_ROWS.map(([k, label]) => h_flex().id(`guard-${k}`).gap(8).items_center()
        .child(div().flex_1().min_w(0).text_size(12).child(label))
        .child(h_flex().gap(4).role("radio_group").accessibility_label(label).children(ACTIONS.map((a, i) =>
          chip(t, `guard-${k}-${a}`, { allow: "Allow", warn: "Warn", block: "Block" }[a], g[k] === a, (_e, cx) => setGuard({ [k]: a }, cx), { position: i + 1, size: 3 }))))),
      checkbox(t, "guard-override", g.allowBlockOverride, (on, cx) => setGuard({ allowBlockOverride: on }, cx), "Let me mount a blocked folder after a deliberate confirmation"),
      div().pt(4).text_size(12).font_semibold().child("Folders you protect"),
      ...g.userPaths.map((u, i) => h_flex().id(`protect-${i}`).gap(8).items_center().text_size(12)
        .child(div().flex_1().min_w(0).truncate().child(safeText(u.path, { home: home(), max: 200 })))
        .child(h_flex().gap(4).children(["warn", "block"].map((a, k) => chip(t, `protect-${i}-${a}`, a === "warn" ? "Warn" : "Block", u.action === a, (_e, cx) => setGuard({ userPaths: g.userPaths.map((x, j) => (j === i ? { ...x, action: a } : x)) }, cx), { position: k + 1, size: 2 }))))
        .child(button(t, `protect-rm-${i}`, "Remove", (_e, cx) => setGuard({ userPaths: g.userPaths.filter((_, j) => j !== i) }, cx), { kind: "ghost" }))),
      h_flex().gap(6).items_center()
        .child(div().flex_1().min_w(0).child(textInput(t, inp.protect, { a11y: "A folder to protect" })))
        .child(button(t, "protect-pick", "Choose…", (_e, cx) => cx.spawn(async cx => { const p = await pickFolder({ prompt: "Protect" }).catch(() => null); if (p) inp.protect.set_value(p); cx.notify(); })))
        .child(button(t, "protect-add", "Protect", (_e, cx) => { const p = inp.protect.value().trim(); if (p) { setGuard({ userPaths: [...g.userPaths, { path: p, action: "block" }] }, cx); inp.protect.set_value(""); } })),
      ...(weak.length ? [statusLine(t, "guard-weak", "warning", `Weaker than the defaults: ${weak.join("; ")}.`)] : []),
    ]));

    body.child(this.renderButtonCard(t, cx));
    body.child(this.renderAlertsCard(t, cx));

    body.child(card(t, "set-ui", "Panel", [
      field(t, "set-monitor", "Network activity", h_flex().gap(4).children([5, 10, 30, 60].map((n, i) =>
        chip(t, `monitor-${n}`, `${n} s`, s.monitorSeconds === n, (_e, cx) => this.saveSettings({ ...s, monitorSeconds: n }, cx), { position: i + 1, size: 4 }))),
      { hint: "How often the Network section asks sbx for new activity while it's shown. It never polls while hidden." }),
      checkbox(t, "set-close-launch", s.closeAfterLaunch, (on, cx) => this.saveSettings({ ...s, closeAfterLaunch: on }, cx), "Close management panel after opening a session",
        { a11y: "Close the management panel after opening a session" }),
      div().text_size(11).text_color(t.dim).child("Open agent, Resume, New agent session, Open shell and Open with sbx run. The panel stays open when something failed or needs your attention."),
      ...(this.settingsSaved && Date.now() - this.settingsSaved < 4000 ? [statusLine(t, "set-saved", "success", "Saved.")] : []),
      div().text_size(11).text_color(t.dim).child("Settings are stored by this mod in Herdr (no secret or environment value is ever stored). Uninstalling the mod keeps them."),
    ]));

    body.child(div().pt(4).text_size(13).font_semibold().child("Diagnostics"));
    body.child(this.renderDiagnostics(t, rows, stale, cx));
    return body;
  }

  // ---- the Docker Sandboxes button (lib/toolbar.js) --------------------------------

  layoutPath(name) { return `${appHome().replace(/[\\/]+$/, "")}/layouts/${name}.json`; }

  renderButtonCard(t, cx) {
    const st = this.btn ?? {};
    const current = typeof shared("layout") === "string" ? shared("layout") : "main";
    const parsedCurrent = st.layouts?.[current];
    const shipped = TB.isShipped(current, parsedCurrent ?? null);
    const inBar = parsedCurrent ? TB.hasToolbar(parsedCurrent) : null;
    const floating = parsedCurrent ? TB.hasButton(parsedCurrent) : null;
    const present = parsedCurrent ? inBar || floating : null;
    const canBar = parsedCurrent ? !!TB.findTabBar(parsedCurrent) : true;
    const hidden = shared(TB.HIDDEN_KEY) === true;
    const key = (() => { try { return keys().find(k => k.action === SHORTCUT_ACTION || k.action === `mod.open {"name":"docker-sbx"}`)?.keys ?? null; } catch { return null; } })();
    if (!st.loaded && !st.loading) this.loadButtonState(cx);
    const withButton = Object.entries(st.layouts ?? {}).filter(([, l]) => TB.hasButton(l) || TB.hasToolbar(l)).map(([n]) => n);
    const side = this.hostPlatform() === "darwin" ? "right end, after Files and Changes" : "left end, away from the window buttons";
    const place = floating ? TB.placementOf(parsedCurrent) : null;
    return card(t, "set-button", "Docker Sandboxes button", [
      div().text_size(11).text_color(t.dim).child(`Herdr Desktop has no toolbar slot for mods, and its own layouts are read-only. In a layout you own, the button can sit in the tab bar row (${side}), where it covers nothing. A floating button is the fallback for layouts without a tab bar. It opens this panel and shows waiting network approvals (ignored ones don't count).`),
      div().text_size(12).child(present === null ? `Current layout: ${current}.` : `Current layout: ${current}${shipped ? " (Herdr's own)" : ""}. ${inBar ? "Button in the tab bar." : floating ? "Floating button added." : "No button."}`),
      ...(withButton.length ? [div().text_size(11).text_color(t.dim).child(`Layouts with the button: ${withButton.join(", ")}.`)] : []),
      h_flex().gap(8).flex_wrap()
        .children([
          present === false && !shipped && canBar ? button(t, "btn-add-bar", `Add to ${current}'s tab bar…`, (_e, cx) => this.addButtonTo(cx, current, false, "toolbar"), { kind: "primary" }) : null,
          present === false && !shipped ? button(t, "btn-add", canBar ? "Floating instead…" : `Add floating button to ${current}…`, (_e, cx) => this.addButtonTo(cx, current, false, "floating"), { kind: canBar ? "ghost" : "primary" }) : null,
          present === false && shipped ? button(t, "btn-clone", `Duplicate ${current} with the button…`, (_e, cx) => this.addButtonTo(cx, current, true, "toolbar"), { kind: "primary" }) : null,
          present ? button(t, "btn-rm", `Remove from ${current}…`, (_e, cx) => this.removeButtonFrom(cx, current)) : null,
        ].filter(Boolean)),
      ...(floating ? [h_flex().gap(4).items_center().flex_wrap().child(div().text_size(11).text_color(t.dim).child("Floating position:"))
        .children(Object.entries(TB.PLACEMENTS).map(([k, p], i) => chip(t, `btn-pl-${k}`, p.label, place === k, (_e, cx) => this.placeButton(cx, current, k), { position: i + 1, size: 4 })))
        .children([canBar ? button(t, "btn-to-bar", "Move into the tab bar…", (_e, cx) => this.addButtonTo(cx, current, false, "toolbar", true), { kind: "ghost" }) : null].filter(Boolean))] : []),
      checkbox(t, "btn-show", !hidden, (on, cx) => { setShared(TB.HIDDEN_KEY, !on); this.saveSettings({ ...this.settings, showShortcut: on }, cx); }, "Show Docker Sandboxes shortcut (where a layout has it)", { a11y: "Show the Docker Sandboxes button" }),
      ...(st.result ? [statusLine(t, "btn-result", st.result.ok ? "success" : "error", st.result.text)] : []),
      div().text_size(11).text_color(t.dim).child(`Also: the command palette entry "Docker Sandboxes"${key ? ` and the keyboard shortcut ${key}` : "; a keyboard shortcut can be added with the installer's --add-shortcut"}.`),
    ]);
  }

  // ---- network approval alerts (lib/attention.js; stored in the shared network.json) ----

  renderAlertsCard(t, cx) {
    const n = this.netState();
    const a = n.alerts ?? {};
    return card(t, "set-alerts", "Network approval alerts", [
      div().text_size(11).text_color(t.dim).child("When a sandbox asks for a destination that needs your approval. Requests you chose to always ignore don't alert. Checked every 15 s while alerts are on, by the Docker Sandboxes button (where your layout has it) or this panel."),
      checkbox(t, "alert-chime", a.chime === true, (on, cx) => this.setAlerts({ chime: on }, cx), "Play a sound", { a11y: "Play a sound when a network approval is waiting" }),
      div().text_size(11).text_color(t.dim).child("Herdr's \"needs you\" sound (Settings › Alerts). Silent while Herdr's sounds are off."),
      checkbox(t, "alert-toast", a.toast === true, (on, cx) => this.setAlerts({ toast: on }, cx), "Show a notification", { a11y: "Show a notification when a network approval is waiting" }),
      div().text_size(11).text_color(t.dim).child("A small window at the bottom right with the same choices as Network › Approvals. It can also ask the sandbox's agent what a request is for, and tell it when you allow one. It stays until you answer or close it."),
      h_flex().gap(6).child(button(t, "alert-try", "Try it", () => { this.chime(); this.openApprovalPopup({ example: true }); }, { kind: "ghost", tooltip: "Plays the sound and shows an example that changes nothing" })),
      ...(n.prefsError ? [statusLine(t, "alert-error", "error", `Couldn't save: ${n.prefsError}`)] : []),
    ]);
  }

  placeButton(cx, name, key) {
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(this.layoutPath(name));
        const r = TB.setPlacement(JSON.parse(text), key);
        if (r.changed) await writeTextFile(this.layoutPath(name), TB.formatLayout(r.layout), text);
        this.btn = { ...this.btn, result: { ok: true, text: `Moved the floating button: ${TB.PLACEMENTS[key].label.toLowerCase()}.` } };
      } catch (e) { this.btn = { ...this.btn, result: { ok: false, text: cleanForDisplay(String(e?.message ?? e), 300) } }; }
      this.btn.loaded = false;
      cx.notify();
    });
  }

  loadButtonState(cx) {
    this.btn = { ...(this.btn ?? {}), loading: true };
    cx.spawn(async cx => {
      const out = {};
      for (const name of (() => { try { return layouts(); } catch { return []; } })().filter(TB.validLayoutName)) {
        try { const text = await readTextFile(this.layoutPath(name)); out[name] = text ? JSON.parse(text) : null; } catch { out[name] = null; }
      }
      this.btn = { ...this.btn, layouts: out, loaded: true, loading: false };
      cx.notify();
    });
  }

  addButtonTo(cx, name, duplicate, mode = "toolbar", replaceFloating = false) {
    cx.spawn(async cx => {
      const target = duplicate ? `${name}-docker-sbx` : name;
      const bar = mode === "toolbar";
      const what = bar ? `a ${TB.TOOLBAR_PX}-px block for the button beside the tab bar (${this.hostPlatform() === "darwin" ? "right end" : "left end"})` : `one floating block ("${TB.BUTTON_ID}")`;
      const yes = await this.confirm({
        title: duplicate ? `Duplicate ${name} and add the button?` : bar ? `Put the button in ${name}'s tab bar?` : `Add the floating button to ${name}?`,
        detail: [
          duplicate ? `${name} is one of Herdr's own layouts, which mods can't change. Herdr duplicates it as "${target}" and switches to it; the panel then adds ${what} to the copy. The copy is yours: it no longer receives Herdr's updates to ${name}. To go back, switch layouts (Ctrl/Cmd-Shift-L) to ${name}.` : `Adds ${what} to layouts/${name}.json${replaceFloating ? " and removes the floating one" : ""}, and changes nothing else in it.`,
          "Remove it here at any time: the layout goes back exactly as it was. Uninstalling the mod removes it too.",
        ].join("\n\n"),
        confirmLabel: duplicate ? "Duplicate and add" : "Add button",
      });
      if (!yes) return;
      try {
        if (duplicate) {
          if ((layouts() ?? []).includes(target)) throw new Error(`A layout named ${target} already exists. Switch to it and add the button there.`);
          run("layout.clone", { name, as: target });
          let text = null;
          for (let i = 0; i < 20 && !text; i++) { await cx.sleep(250); text = await readTextFile(this.layoutPath(target)); }
          if (!text) throw new Error("Herdr didn't create the duplicate.");
        }
        const text = await readTextFile(this.layoutPath(target));
        if (!text) throw new Error(`layouts/${target}.json wasn't found.`);
        let layout = JSON.parse(text);
        if (replaceFloating) layout = TB.removeButton(layout).layout;
        const r = bar ? TB.addToolbar(target, layout, this.hostPlatform()) : TB.addButton(target, layout);
        if (r.refused) throw new Error(r.refused);
        if (r.added || replaceFloating) await writeTextFile(this.layoutPath(target), TB.formatLayout(r.layout), text);
        setShared(TB.HIDDEN_KEY, false);
        this.btn = { ...this.btn, result: { ok: true, text: r.added ? `Added the button to ${target}${duplicate ? " (now shown)" : ""}${bar ? ", in the tab bar." : ". It's at the bottom right; choose another position below, or drag it."}` : `${target} already has the button.` } };
      } catch (e) {
        this.btn = { ...this.btn, result: { ok: false, text: cleanForDisplay(String(e?.message ?? e), 300) } };
      }
      this.btn.loaded = false;
      cx.notify();
    });
  }

  removeButtonFrom(cx, name) {
    cx.spawn(async cx => {
      const yes = await this.confirm({ title: `Remove the button from ${name}?`, detail: `Removes only what this mod added to layouts/${name}.json (the tab bar block or the floating block); the rest of the file is unchanged.`, confirmLabel: "Remove button" });
      if (!yes) return;
      try {
        const text = await readTextFile(this.layoutPath(name));
        if (!text) throw new Error(`layouts/${name}.json wasn't found.`);
        const a = TB.removeButton(JSON.parse(text)), b = TB.removeToolbar(a.layout);
        const r = { layout: b.layout, removed: a.removed || b.removed };
        if (r.removed) await writeTextFile(this.layoutPath(name), TB.formatLayout(r.layout), text);
        this.btn = { ...this.btn, result: { ok: true, text: r.removed ? `Removed the button from ${name}.` : `${name} doesn't have the button.` } };
      } catch (e) {
        this.btn = { ...this.btn, result: { ok: false, text: cleanForDisplay(String(e?.message ?? e), 300) } };
      }
      this.btn.loaded = false;
      cx.notify();
    });
  }
}
