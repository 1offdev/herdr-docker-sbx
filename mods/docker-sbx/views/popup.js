// The approval popup: a small window at the bottom right when a sandbox's request needs an answer.
// Another copy of this mod, props {part: "approval"}. It has the choices of Network › Approvals
// (Docker's options and "Always ignore…"), and can write to the agent in that sandbox: ask what a
// request is for, and say when one was allowed. Rules for writing to agents: lib/popup.js.
//
// It never takes the keyboard, so what the person is typing can't answer it. Allow and Always ignore
// ask once more in the popup, with their button in another place; Dismiss keeps things blocked and
// is one click. openOverlay needs a position and Herdr doesn't tell mods the window's size, so a
// transparent copy as large as the window ({part: "approval-place"}) measures it first and goes away.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, checking, closeOverlay, openOverlay, props, run, setShared, settings, theme } from "herdr";
import { OPEN_NETWORK_KEY } from "../lib/attention.js";
import { hcArgs, parseHcError, parseMachines, parseTerminalState } from "../lib/hc.js";
import { approvalTarget, describeIgnore, ignoreChoices, ignorePreview, splitApprovals } from "../lib/netfilter.js";
import { TIMEOUTS } from "../lib/platform.js";
import { optionMeaning } from "../lib/policy.js";
import { allowedMessage, askMessage, currentApproval, neighbour, POPUP, popupAt, sandboxAgents, SEND_TIMEOUT, sendPlan, siteUrl } from "../lib/popup.js";
import { cleanForDisplay } from "../lib/redact.js";
import { button, checkbox, chip, dot, spinner } from "../ui.js";

const MOD = "docker-sbx";
const RELOAD_MS = 10_000;
const CLOSE_AFTER_MS = 5_000;

// The one popup, known to every copy of the mod (they share this module): the copy that sees a new
// request asks an open popup to look again instead of opening a second one.
let SHOWN = null; // { overlay, example, reload }

const EXAMPLE = Object.freeze({
  id: "example", sandbox: "example-sandbox", title: "api.example.com:443", detail: "Protocol: TCP", kind: "network", createdAt: null,
  options: [{ id: "allow", label: "Allow" }, { id: "dismiss", label: "Dismiss" }],
});

const ago = iso => {
  const t = Date.parse(iso ?? "");
  if (!t) return null;
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`;
};
/** Tells two agents in one sandbox apart: "Claude Code (tab 2)". */
const agentLabel = x => `${x.name} (${x.tab ? `tab ${cleanForDisplay(x.tab, 20)}` : x.address.split("/")[1]})`;
// A press that isn't stopped drags a Herdr window: controls stop it.
const controls = el => el.on_mouse_down("left", (_e, cx) => cx.stop_propagation());

export class PopupView {
  /** Opens the popup, or has the open one look again. → false when Herdr couldn't open it. */
  openApprovalPopup({ first = null, example = false } = {}) {
    if (SHOWN && !SHOWN.example && !example) { SHOWN.reload = true; return true; }
    try {
      if (SHOWN) closeOverlay(SHOWN.overlay);
      // Always a window: Herdr fits a popup's size to the room it has, so it can't measure.
      const overlay = openOverlay({ mod: MOD, kind: "window", frame: "none", width: 1, height: 1, props: { part: "approval-place", first, example } });
      SHOWN = { overlay, example, reload: false };
      return true;
    } catch { SHOWN = null; return false; }
  }

  renderPopupPlace(p) {
    return div().id("approval-place").size_full().on_size_change(size => {
      if (this.placed || !size?.width) return;
      this.placed = true;
      const overlay = openOverlay({
        // The example is asked for in the panel, a dialog, which windows stay under; popups don't.
        mod: MOD, kind: p.example ? "popup" : "window", width: POPUP.width, height: POPUP.height, at: popupAt(size, Number(settings()?.zoom) || 1),
        props: { part: "approval", first: p.first ?? null, example: !!p.example },
      });
      SHOWN = { overlay, example: !!p.example, reload: false };
      closeOverlay(p.overlay);
    });
  }

  popupClosed(p) { if (SHOWN?.overlay === p.overlay) SHOWN = null; }

  initPopup(p, cx) {
    this.part = p.part;
    if (p.part !== "approval") return;
    this.tools = {}; this.build = null; this.versions = {}; this.caps = {}; this.machines = [];
    this.netState();
    this.pop = { id: null, step: null, option: null, entry: null, busy: null, sending: 0, to: null, result: null, loadedAt: 0, loading: false, closeAt: 0 };
    if (checking()) return;
    if (p.example) { this.pop.loadedAt = Date.now(); this.pop.id = EXAMPLE.id; return; }
    SHOWN = { overlay: p.overlay, example: false, reload: false }; // also after a reload of the mod's files
    cx.spawn(async cx => { await this.loadHostInfo(); await this.reloadPopup(cx); });
    cx.timer.every(1_000, cx => {
      const s = this.pop;
      if (s.closeAt && Date.now() >= s.closeAt && !this.popupBusy()) return closeOverlay(p.overlay);
      if (s.loading || !s.loadedAt || s.busy) return;
      if (SHOWN?.reload || Date.now() - s.loadedAt >= RELOAD_MS) { if (SHOWN) SHOWN.reload = false; cx.spawn(async cx => this.reloadPopup(cx)); }
    });
  }

  popupBusy() { return !!(this.pop.busy || this.pop.sending > 0 || this.net?.saving); }

  popupList() { return props()?.example ? [EXAMPLE] : splitApprovals(this.net.approvals, this.net.ignore).visible; }

  async reloadPopup(cx) {
    const s = this.pop;
    s.loading = true;
    try {
      const [m] = await Promise.all([this.hcRun(hcArgs.machines()).catch(() => null), this.loadApprovals(cx)]);
      if (m?.code === 0) try { this.machines = parseMachines(m.stdout); } catch { /* keep the last list */ }
    } finally { s.loading = false; s.loadedAt = Date.now(); }
    this.settlePopup();
    cx.notify();
  }

  /** After any change: keep showing the same request while it waits, else the next; with none left, close. */
  settlePopup() {
    const s = this.pop, list = this.popupList();
    const a = currentApproval(list, s.id, props()?.first);
    if ((a?.id ?? null) !== s.id) { s.id = a?.id ?? null; this.popupStep(null); }
    // Nothing left: close, after a moment when there is a result to read. An error stays until closed.
    if (list.length || this.net.approvalsError || s.result?.ok === false) s.closeAt = 0;
    else if (!s.closeAt) s.closeAt = Date.now() + (s.result ? CLOSE_AFTER_MS : 0);
  }

  popupStep(step, { option = null, entry = null } = {}) { Object.assign(this.pop, { step, option, entry }); }

  popupAgents(a) { return props()?.example ? [{ address: "example/t1", name: "Claude Code", status: "idle", tab: null }] : sandboxAgents(agents(), this.machines, a?.sandbox); }

  popupAgent(a) {
    const all = this.popupAgents(a);
    const agent = all.find(x => x.address === this.pop.to) ?? all[0] ?? null;
    return agent && all.length > 1 ? { ...agent, name: agentLabel(agent) } : agent;
  }

  popupAnswer(cx, a, o) {
    const s = this.pop;
    if (s.busy) return;
    if (props()?.example) { this.popupStep(null); s.result = { ok: true, text: "This is an example. Nothing was changed." }; return cx.notify(); }
    const agent = o.id === "allow" && this.net.alerts.tellAgent ? this.popupAgent(a) : null;
    s.busy = `${o.label}…`; s.result = null;
    cx.notify();
    cx.spawn(async cx => {
      const r = await this.answerApproval(cx, a, o);
      const what = cleanForDisplay(a.title || "the request", 80);
      s.busy = null;
      if (!r.ok) s.result = r;
      else if (o.id === "allow") s.result = { ok: true, text: `Allowed ${what}.${r.rule === false ? " The rule isn't listed yet; check Network › Rules." : ""}` };
      else s.result = { ok: true, text: o.id === "dismiss" ? `Dismissed ${what}. It stays blocked.` : `${o.label}: ${what}.` };
      const said = s.result;
      if (r.ok && agent) {
        s.sending++; s.result = { ok: true, text: `${said.text} Telling ${agent.name}…` };
        this.settlePopup(); cx.notify();
        const m = await this.writeToAgent(agent, allowedMessage(a));
        s.sending--;
        s.result = m.ok ? { ok: true, text: `${said.text} Told ${agent.name}.` } : { ok: false, text: `${said.text} ${agent.name} wasn't told: ${m.text}` };
        s.closeAt = 0;
      }
      this.settlePopup();
      cx.notify();
    });
  }

  popupAsk(cx, a, agent) {
    const s = this.pop;
    if (s.sending || s.busy) return;
    if (props()?.example) { s.result = { ok: true, text: "This is an example. Nothing was sent." }; return cx.notify(); }
    s.sending++;
    const asking = s.result = { ok: true, text: `Asking ${agent.name}…` };
    cx.notify();
    cx.spawn(async cx => {
      const m = await this.writeToAgent(agent, askMessage(a));
      s.sending--;
      // Answered in the meantime: that result is the one to read.
      if (!s.busy && s.result === asking) s.result = m.ok ? { ok: true, text: `Asked ${agent.name}. The answer appears in its terminal.` } : { ok: false, text: `${agent.name} wasn't asked: ${m.text}` };
      this.settlePopup();
      cx.notify();
    });
  }

  /** Pastes a message into an agent's terminal and presses Enter, only in a state where that is safe. */
  async writeToAgent(agent, text) {
    try {
      for (let tries = 0; tries < 4; tries++) {
        const g = await this.hcRun(hcArgs.get(agent.address), TIMEOUTS.list);
        if (g.code !== 0) return { ok: false, text: cleanForDisplay(parseHcError(g.stderr, g.stdout)?.message || "its terminal is gone.", 200) };
        const plan = sendPlan(parseTerminalState(g.stdout), agent.name);
        if (plan.refuse) return { ok: false, text: plan.refuse };
        const r = await this.hcRun(hcArgs.send(agent.address, text, plan.flag), SEND_TIMEOUT);
        if (r.code === 0) return { ok: true };
        const e = parseHcError(r.stderr, r.stdout);
        if (e?.kind !== "status_mismatch") return { ok: false, text: e?.kind === "blocked" ? sendPlan("blocked", agent.name).refuse : cleanForDisplay(e?.message || `hc send exited ${r.code}`, 200) };
      }
      return { ok: false, text: "its state kept changing. Try again." };
    } catch (e) {
      return { ok: false, text: /time/i.test(String(e?.message ?? e)) ? "Herdr didn't confirm in time; check its terminal." : cleanForDisplay(String(e?.message ?? e), 200) };
    }
  }

  // ---- drawing ----------------------------------------------------------------------------

  renderPopup(p) {
    const t = theme(), s = this.pop, n = this.net;
    const list = this.popupList();
    const a = currentApproval(list, s.id, p.first);
    const i = a ? list.findIndex(x => x.id === a.id) : -1;
    const go = step => (_e, cx) => { s.id = neighbour(list, a.id, step).id; this.popupStep(null); if (!s.sending) s.result = null; cx.notify(); };
    const head = h_flex().flex_none().items_center().gap(8).pl(14).pr(8).h(36)
      .child(dot(a ? t.working : t.dim))
      .child(div().flex_1().min_w(0).truncate().font_semibold().text_size(13).child(p.example ? "Example: network approval waiting" : a || !s.loadedAt ? "Network approval waiting" : "No network approvals waiting"))
      .child(controls(h_flex().items_center().gap(2).children([
        ...(list.length > 1 ? [
          button(t, "pop-prev", "‹", go(-1), { kind: "ghost", disabled: !!s.busy, a11y: "Previous request" }),
          div().text_size(11).text_color(t.dim).child(`${i + 1} of ${list.length}`),
          button(t, "pop-next", "›", go(1), { kind: "ghost", disabled: !!s.busy, a11y: "Next request" })] : []),
        button(t, "pop-close", "×", () => closeOverlay(p.overlay), { kind: "ghost", disabled: !!s.busy || !!n.saving, a11y: "Close; the request keeps waiting", tooltip: "Close. The request keeps waiting in Network › Approvals." }),
      ])));
    const body = v_flex().id("pop-body").flex_1().min_h(0).overflow_y_scrollbar().px(14).gap(8);
    if (a) this.renderPopupRequest(t, body, a);
    else body.child(div().text_size(12).text_color(t.muted).child(s.loadedAt ? "Nothing needs an answer." : "Reading the request…"));
    const note = s.busy ? { text: s.busy, ok: true } : n.prefsError ? { ok: false, text: `Couldn't save: ${n.prefsError}` } : n.approvalsError ? { ok: false, text: `sbx policy approval ls failed: ${n.approvalsError}` } : s.result;
    return v_flex().id("approval-popup").size_full().min_h(0).bg(t.popover).text_size(13).text_color(t.foreground).role("dialog").accessibility_label("Network approval waiting")
      .child(head).child(body)
      .child(h_flex().flex_none().items_center().gap(6).pl(14).pr(8).py(6).min_h(36).border_t_1().border_color(t.border).text_size(11)
        .children([s.busy || s.sending ? spinner(t) : null].filter(Boolean))
        .child(div().flex_1().min_w(0).role(note?.ok === false ? "alert" : "status").text_color(note?.ok === false ? t.blocked : t.muted).child(note?.text ?? ""))
        .child(controls(div().flex_none().child(button(t, "pop-open", "Open Network", () => {
          if (!p.example) { setShared(OPEN_NETWORK_KEY, true); run("mod.open", { name: MOD }); }
          closeOverlay(p.overlay);
        }, { kind: "ghost", disabled: this.popupBusy(), a11y: "Open Docker Sandboxes on Network, Approvals" })))));
  }

  renderPopupRequest(t, body, a) {
    const s = this.pop;
    const { protocol } = approvalTarget(a);
    body.child(v_flex().gap(2)
      .child(div().id("pop-title").truncate().font_family("monospace").text_size(13).font_semibold().tooltip(cleanForDisplay(a.title || a.id, 300)).child(cleanForDisplay(a.title || a.id, 120)))
      .child(div().truncate().text_size(12).text_color(t.muted).child([a.sandbox ? `from ${cleanForDisplay(a.sandbox, 80)}` : "sandbox unknown", protocol?.toUpperCase(), ago(a.createdAt)].filter(Boolean).join(" · "))));
    if (s.step === "confirm") return this.renderPopupConfirm(t, body, a);
    if (s.step === "ignore") return this.renderPopupIgnore(t, body, a);
    if (s.step === "ignore-confirm") return this.renderPopupIgnoreConfirm(t, body, a);
    const off = !!s.busy, url = siteUrl(a);
    body.child(controls(h_flex().gap(6).flex_wrap()
      .children(a.options.map(o => (o.id === "dismiss"
        ? button(t, "pop-dismiss", o.label, (_e, cx) => this.popupAnswer(cx, a, o), { disabled: off, tooltip: optionMeaning(o.id, a) })
        : button(t, `pop-${o.id}`, `${o.label}…`, (_e, cx) => { this.popupStep("confirm", { option: o }); if (!s.sending) s.result = null; cx.notify(); }, { kind: o.id === "allow" ? "primary" : "secondary", disabled: off, tooltip: optionMeaning(o.id, a) }))))
      .child(button(t, "pop-ignore", "Always ignore…", (_e, cx) => { this.popupStep("ignore"); if (!s.sending) s.result = null; cx.notify(); }, { kind: "ghost", disabled: off, tooltip: "Stop asking about requests like this. It stays blocked; not a network rule." }))
      // The person's own browser on this computer: the sandbox's rules don't apply and nothing is answered.
      .children([url ? button(t, "pop-site", "View site", (_e, cx) => {
        if (props()?.example) { s.result = { ok: true, text: "This is an example. Nothing was opened." }; return cx.notify(); }
        cx.open_url(url);
        if (!s.sending) s.result = { ok: true, text: `Opened ${cleanForDisplay(url, 90)} in your browser. Still blocked for the sandbox.` };
        cx.notify();
      }, { kind: "ghost", a11y: `Open ${url} in your browser`, tooltip: `Opens ${url} in your browser on this computer. The sandbox stays blocked.` }) : null].filter(Boolean))));
    this.renderPopupAgent(t, body, a);
  }

  /** The agent row: who gets the messages, "ask", and a way to its terminal. */
  renderPopupAgent(t, body, a) {
    const s = this.pop, all = this.popupAgents(a), agent = this.popupAgent(a);
    if (!agent) return body.child(div().text_size(11).text_color(t.dim).child(a.sandbox ? "No agent that Herdr can write to is open in this sandbox." : "Docker didn't say which sandbox asked."));
    if (all.length > 1) body.child(controls(h_flex().gap(4).flex_wrap().items_center().children(all.slice(0, 6).map((x, i) =>
      chip(t, `pop-to-${x.address}`, agentLabel(x), x.address === agent.address, (_e, cx) => { s.to = x.address; cx.notify(); }, { position: i + 1, size: all.length })))));
    const blocked = agent.status === "blocked";
    body.child(controls(h_flex().gap(6).items_center()
      .child(button(t, "pop-ask", "Ask what it's for", (_e, cx) => this.popupAsk(cx, a, agent), { disabled: !!s.busy || s.sending > 0 || blocked, a11y: `Ask ${agent.name} what this request is for`, tooltip: `Sends ${agent.name} a message: what is this request for, and do you need it?` }))
      .child(button(t, "pop-show", "Show agent", () => { if (!props()?.example) { run("agent.focus", { terminal: agent.address }); } }, { kind: "ghost", tooltip: "Go to its terminal. This popup stays open." }))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(blocked ? "waiting for your answer there" : all.length > 1 ? agent.status ?? "open" : `${agent.name} · ${agent.status ?? "open"}`))));
  }

  renderPopupConfirm(t, body, a) {
    const s = this.pop, o = s.option, agent = o.id === "allow" ? this.popupAgent(a) : null;
    body.child(div().text_size(12).text_color(t.muted).child(o.id === "allow" ? `Allows this host and port from now on, only for ${cleanForDisplay(a.sandbox ?? "the sandbox that asked", 80)}. The blocked request isn't replayed.` : optionMeaning(o.id, a)));
    if (agent) body.child(controls(h_flex().child(checkbox(t, "pop-tell", this.net.alerts.tellAgent, (on, cx) => { if (props()?.example) { this.net.alerts = { ...this.net.alerts, tellAgent: on }; cx.notify(); } else this.setAlerts({ tellAgent: on }, cx); }, `Tell ${agent.name} it was allowed`))));
    body.child(this.popupChoice(t, o.label, o.id === "allow" ? "primary" : "secondary", cx => { this.popupStep(null); this.popupAnswer(cx, a, o); }, null));
  }

  renderPopupIgnore(t, body, a) {
    body.child(h_flex().items_center().gap(8)
      .child(div().flex_1().min_w(0).text_size(11).text_color(t.dim).child("Stops asking; it stays blocked. Undo it in Network."))
      .child(controls(div().flex_none().child(button(t, "pop-ig-back", "Back", (_e, cx) => { this.popupStep(null); cx.notify(); })))));
    body.child(controls(v_flex().gap(4).items_start()
      .children(ignoreChoices(a).map((c, k) => button(t, `pop-ig-${k}`, c.label, (_e, cx) => { this.popupStep("ignore-confirm", { entry: c.entry }); cx.notify(); }, { kind: k === 0 ? "secondary" : "ghost" })))));
  }

  renderPopupIgnoreConfirm(t, body, a) {
    const s = this.pop, e = s.entry;
    const hides = ignorePreview(e, { approvals: this.popupList() }).approvals;
    body.child(div().text_size(12).text_color(t.muted).child(`${describeIgnore(e)}. Hides ${hides} waiting request${hides === 1 ? "" : "s"} now and later ones like ${hides === 1 ? "it" : "them"}. They stay blocked.`));
    body.child(this.popupChoice(t, "Ignore", "primary", cx => {
      this.popupStep(null);
      if (props()?.example) s.result = { ok: true, text: "This is an example. Nothing was changed." };
      else { this.putIgnore(e, cx); s.result = { ok: true, text: `Ignoring ${describeIgnore(e).split(" · ")[0]}.` }; this.settlePopup(); }
      cx.notify();
    }, "ignore"));
  }

  /** Back and the confirming button, at the right: a double click on the first button can't confirm. */
  popupChoice(t, label, kind, onYes, back) {
    return h_flex().justify_end().child(controls(h_flex().gap(6)
      .child(button(t, "pop-back", "Back", (_e, cx) => { this.popupStep(back); cx.notify(); }))
      .child(button(t, "pop-yes", label, (_e, cx) => onYes(cx), { kind }))));
  }
}
