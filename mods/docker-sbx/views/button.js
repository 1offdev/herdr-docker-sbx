// The small Docker Sandboxes button: a copy of this mod given props {part: "button"},
// placed by the panel as a floating block in a layout the person owns (see lib/toolbar.js).
// It opens the panel and shows how many network approvals wait. It checks sbx gently (every 30 s,
// only while the window is shown and the button isn't hidden); the panel shares fresher counts.
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { appHome, checking, exec, readTextFile, run, setShared, shared, theme, window } from "herdr";
import { parseApprovals } from "../lib/policy.js";
import { approvalCounts, IGNORE_KEY, normalizeIgnore } from "../lib/netfilter.js";
import { TIMEOUTS } from "../lib/platform.js";
import { APPROVALS_KEY, buttonBadge, buttonTooltip, HIDDEN_KEY } from "../lib/toolbar.js";

const BUTTON_POLL_MS = 30_000;

export class ButtonView {
  initButton(_p, cx) {
    this.part = "button";
    if (checking()) return;
    let sbxPath = "sbx", busy = false;
    const check = async () => {
      if (busy || shared(HIDDEN_KEY) === true || window()?.visible === false) return;
      const last = shared(APPROVALS_KEY);
      if (last && Date.now() - (last.at ?? 0) < BUTTON_POLL_MS / 2) return; // the panel checked just now
      busy = true;
      try {
        const r = await exec(sbxPath, ["--no-input", "policy", "approval", "ls", "--json"], { timeout: TIMEOUTS.list });
        // Requests on the ignore list don't count (same list as the panel: this mod's storage).
        let ignore = [];
        try { ignore = normalizeIgnore(JSON.parse(localStorage.getItem(IGNORE_KEY) ?? "[]")); } catch { ignore = []; }
        if (r.code === 0) this.applyBadge(approvalCounts(parseApprovals(r.stdout), ignore).pending);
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
    cx.timer.every(BUTTON_POLL_MS, () => { check(); });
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
