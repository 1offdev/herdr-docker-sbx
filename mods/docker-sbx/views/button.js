// The small Docker Sandboxes button: a copy of this mod given props {part: "button"},
// placed by the panel as a floating block in a layout the person owns (see lib/toolbar.js).
// It opens the panel and shows how many network approvals wait. It checks sbx gently (every 30 s,
// only while the window is shown and the button isn't hidden); the panel shares fresher counts.
// With network alerts on (lib/attention.js), it checks every 15 s, also while hidden, and the copy
// that first sees a new approval plays Herdr's "needs you" sound and/or opens the approval popup
// (views/popup.js).
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { appHome, checking, exec, notify, playSound, readTextFile, run, setShared, shared, theme, window } from "herdr";
import { parseApprovals } from "../lib/policy.js";
import { splitApprovals } from "../lib/netfilter.js";
import { alertMessage, netPrefsPath, newApprovals, OPEN_NETWORK_KEY, parseNetPrefs, SEEN_KEY } from "../lib/attention.js";
import { cleanForDisplay } from "../lib/redact.js";
import { TIMEOUTS } from "../lib/platform.js";
import { APPROVALS_KEY, buttonBadge, buttonTooltip, HIDDEN_KEY } from "../lib/toolbar.js";

const BUTTON_POLL_MS = 30_000;
const ALERT_POLL_MS = 15_000;

/** The shared network preferences (ignore list, alerts); missing or unreadable → defaults. */
export async function readNetPrefs() {
  return parseNetPrefs(await readTextFile(netPrefsPath(appHome())).catch(() => null));
}

export class ButtonView {
  initButton(_p, cx) {
    this.part = "button";
    if (checking()) return;
    let sbxPath = "sbx", busy = false, alertsOn = false;
    const check = async () => {
      if (busy) return;
      // Alerts need checks while the button is hidden or the window isn't shown; the count alone doesn't.
      if (!alertsOn && (shared(HIDDEN_KEY) === true || window()?.visible === false)) return;
      const last = shared(APPROVALS_KEY);
      const every = alertsOn ? ALERT_POLL_MS : BUTTON_POLL_MS;
      if (last && Date.now() - (last.at ?? 0) < every / 2) return; // another copy or the panel checked just now
      busy = true;
      try {
        // The same ignore list as the panel (lib/attention.js: a file, since storage is per props).
        const prefs = await readNetPrefs();
        alertsOn = prefs.alerts.chime || prefs.alerts.toast;
        const r = await exec(sbxPath, ["--no-input", "policy", "approval", "ls", "--json"], { timeout: TIMEOUTS.list });
        if (r.code === 0) this.noteApprovals(splitApprovals(parseApprovals(r.stdout), prefs.ignore).visible, prefs.alerts);
      } catch { /* sbx missing or slow: keep the last count */ }
      finally { busy = false; }
    };
    cx.spawn(async () => {
      try {
        const tools = JSON.parse((await readTextFile(appHome().replace(/[\\/]+$/, "") + "/data/docker-sbx/tools.json")) ?? "{}");
        if (typeof tools?.sbx === "string" && tools.sbx) sbxPath = tools.sbx;
      } catch { /* default: sbx on PATH */ }
      await check();
    });
    cx.timer.every(ALERT_POLL_MS, () => { check(); });
  }

  /**
   * Pending approvals that aren't ignored: updates the badge everywhere and, for ones not seen
   * before, plays the sound and/or opens the popup the person turned on. Shared state
   * records what was seen, so one copy alerts once however many copies and windows there are.
   */
  noteApprovals(visible, alerts = {}) {
    this.applyBadge(visible.length);
    const r = newApprovals(shared(SEEN_KEY), visible);
    if (r.changed) setShared(SEEN_KEY, r.seen);
    if (r.fresh.length) this.alertApprovals(r.fresh, visible.length, alerts);
  }

  alertApprovals(fresh, pending, alerts) {
    const clean = fresh.map(a => ({ ...a, title: cleanForDisplay(a.title, 120), sandbox: a.sandbox ? cleanForDisplay(String(a.sandbox), 80) : null }));
    if (alerts.chime) this.chime();
    if (alerts.toast && !this.openApprovalPopup({ first: fresh[0].id })) {
      const m = alertMessage(clean, pending); // no popup: Herdr's own notification, a click opens the panel
      if (m) {
        setShared(OPEN_NETWORK_KEY, true);
        try { notify({ ...m, level: "warning", timeout: 30_000, action: { name: "mod.open", args: { name: "docker-sbx" } } }); } catch { /* no toast */ }
      }
    }
  }

  /** Herdr's "needs you" sound, unless sounds are off in Herdr's Settings › Alerts. */
  chime() {
    (async () => {
      let on = true;
      try { on = JSON.parse((await readTextFile(appHome().replace(/[\\/]+$/, "") + "/settings.json")) ?? "{}")?.sounds?.enabled !== false; } catch { on = true; }
      if (on) try { playSound("blocked"); } catch { /* no sound */ }
    })();
  }

  /** Shares the pending-approval count with every copy (the button, other windows). */
  applyBadge(count) {
    const last = shared(APPROVALS_KEY);
    if (last?.count === count && Date.now() - (last.at ?? 0) < BUTTON_POLL_MS / 2) return;
    setShared(APPROVALS_KEY, { count, at: Date.now() });
  }

  renderButton(_cx, p = {}) {
    const t = theme();
    if (shared(HIDDEN_KEY) === true) return div();  // a floating block sizes to its content: nothing shows
    const count = shared(APPROVALS_KEY)?.count ?? 0;
    const label = buttonBadge(count);
    const btn = this.buttonBody(t, count, label);
    // In the tab bar row (0.4.0): centred in its fixed-width block; the block can move the window,
    // so a press on the button itself stops there (AGENTS.md: window_drag).
    if (p.part === "toolbar") return h_flex().id("sbx-toolbar").size_full().items_center().justify_center()
      .child(div().on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(btn));
    return btn;
  }

  buttonBody(t, count, label) {
    return h_flex().id("sbx-button").items_center().gap(5).h(26).px(7).rounded(6).cursor_pointer()
      .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .role("button").accessibility_label(buttonTooltip(count)).tooltip(buttonTooltip(count))
      .on_click(() => run("mod.open", { name: "docker-sbx" }))
      .child(svg("mods/docker-sbx/sandbox.svg").size(16).flex_none())
      .children([label ? div().id("sbx-button-count").px(5).h(16).rounded(8).bg(t.working).text_color(t.solid_foreground).text_size(10).font_semibold().items_center().child(label) : null].filter(Boolean));
  }
}
