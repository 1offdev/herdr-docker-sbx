// Network section: activity, rules, approvals and a "would it be allowed?"
// check. Mixed into the panel (see main.js); decisions live in lib/policy.js.
//
// What the panel can show is what sbx 0.55 reports: `sbx policy log` aggregates by host (count,
// first and last seen), not individual requests, and covers what went through Docker's proxies.
// The section says so instead of implying more.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState } from "gpui-base";
import { appHome, home, readTextFile, writeTextFile } from "herdr";
import {
  buildRule, checkArgv, filterActivity, mergeActivity, optionMeaning, parseApprovals, parseCheck, parseLog, parsePolicy, PROXY_LABEL,
  removeRuleArgv, respondArgv, rulePreview, ruleScopeText, ruleSource,
} from "../lib/policy.js";
import {
  approvalCounts, approvalTarget, activityTarget, checkIgnoreHost, clearHistory, describeIgnore, filterRules, ignoredBy, ignoreChoices, ignoreKey,
  ignorePreview, IGNORE_KEY, makeIgnore, mergeIgnore, normalizeIgnore, restoreHistory, splitApprovals, undoClear,
} from "../lib/netfilter.js";
import { TIMEOUTS } from "../lib/platform.js";
import { DEFAULT_ALERTS, formatNetPrefs, netPrefsPath, parseNetPrefs } from "../lib/attention.js";
import { cleanForDisplay, safeText } from "../lib/redact.js";
import { button, card, checkbox, chip, field, spinner, statusLine, textInput } from "../ui.js";

const VIEWS = [
  { id: "activity", label: "Activity" }, { id: "rules", label: "Rules" }, { id: "approvals", label: "Approvals" }, { id: "check", label: "Check a destination" },
];
const ago = iso => {
  const t = Date.parse(iso ?? "");
  if (!t) return "";
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : String(iso).slice(0, 16).replace("T", " ");
};

export class NetworkView {
  netState() {
    if (!this.net) {
      const mk = p => InputState.new({ placeholder: p });
      this.net = {
        view: "activity", entries: [], updatedAt: null, logError: null, lastLog: 0, paused: false, clearedAt: 0, loadingLog: false,
        filter: { sandbox: null, result: "all" }, rules: null, rulesError: null, scope: "all", approvals: [], approvalsError: null, lastApprovals: 0,
        form: { decision: "allow", sandbox: null, protocols: [], busy: false, errors: [], result: null }, check: { sandbox: null, result: null, busy: false },
        inputs: {
          query: mk("Filter by host or rule"), resources: mk("api.example.com, *.example.org, 10.0.0.0/24:5432"), target: mk("https://api.example.com or host:port"),
          ruleQuery: mk("Host, *.domain, IP or CIDR (stored rule text)"), rulePort: mk("any"), igHost: mk("telemetry.example.com or **.example.com"), igPort: mk("any"),
        },
        // The ignore list (this panel's display preference; not a Docker rule).
        ignore: this.loadIgnore(), alerts: { ...DEFAULT_ALERTS }, apView: "pending", igForm: null, igChoose: null, igUndo: null, igResult: null,
        // Rule filters (display only; "Check a destination" asks sbx).
        rf: { decision: null, scope: null, protocol: null, source: null, sandbox: null },
      };
      for (const i of Object.values(this.net.inputs)) i.on("change", (_e, cx) => cx.notify());
      this.net.inputs.target.on("submit", (_e, cx) => this.runCheck(cx)); // runCheck spawns
    }
    return this.net;
  }

  // ---- ignore list and alerts ----
  // Kept in <appHome>/data/docker-sbx/network.json so the buttons read the same list (lib/attention.js:
  // Herdr's storage is per props). The panel's storage keeps a copy: the list shows at once, and
  // it is moved into the file the first time a panel opens after 0.4.1.

  loadIgnore() {
    try { return normalizeIgnore(JSON.parse(localStorage.getItem(IGNORE_KEY) ?? "[]")); } catch { return []; }
  }

  /** Reads the shared file; with none yet, writes one from this panel's stored list. */
  async loadNetPrefs(cx) {
    const n = this.netState();
    const path = netPrefsPath(appHome());
    const text = await readTextFile(path).catch(() => null);
    const prefs = parseNetPrefs(text);
    if (n.saving) return; // our own change is on its way: it takes over the stored result
    if (prefs.found) this.takeNetPrefs(prefs);
    else {
      await writeTextFile(path, formatNetPrefs({ ignore: n.ignore, alerts: n.alerts }), text).catch(() => null);
    }
    n.prefsLoaded = true;
    this.applyBadge?.(approvalCounts(n.approvals, n.ignore).pending);
    cx?.notify();
  }

  /**
   * Changes the shared file: `change` gets what it holds now ({ignore, alerts}) and returns what it
   * should hold. The panel and the approval popup both write it, so each applies only its own change.
   * One at a time; this copy takes over the stored result once its last change is written.
   */
  saveNetPrefs(change, cx) {
    const n = this.netState();
    n.saving = (n.saving ?? 0) + 1;
    const before = n.saveQueue ?? Promise.resolve();
    let release;
    n.saveQueue = new Promise(r => (release = r));
    // From a click: its cx isn't valid after an await, so the work runs in cx.spawn.
    cx.spawn(async cx => {
      await before;
      const path = netPrefsPath(appHome());
      let stored = null;
      try {
        for (let tries = 0; !stored; tries++) {
          const cur = await readTextFile(path).catch(() => null);
          const prefs = parseNetPrefs(cur);
          const text = formatNetPrefs(change(prefs.found ? prefs : { ignore: n.ignore, alerts: n.alerts }));
          try { if (cur !== text) await writeTextFile(path, text, cur); stored = parseNetPrefs(text); }
          catch (e) { if (tries >= 2) throw e; } // changed since it was read: read it again
        }
      } catch (e) { n.prefsError = cleanForDisplay(String(e?.message ?? e), 200); }
      if (--n.saving === 0 && stored) this.takeNetPrefs(stored);
      release();
      cx.notify();
    });
  }

  takeNetPrefs(prefs) {
    const n = this.netState();
    n.ignore = prefs.ignore;
    n.alerts = prefs.alerts;
    localStorage.setItem(IGNORE_KEY, JSON.stringify(n.ignore));
  }

  saveIgnore(list, cx) {
    const n = this.netState();
    const before = n.ignore;
    const next = n.ignore = normalizeIgnore(list);
    localStorage.setItem(IGNORE_KEY, JSON.stringify(n.ignore));
    n.prefsError = null;
    this.saveNetPrefs(p => ({ ...p, ignore: mergeIgnore(before, next, p.ignore) }), cx);
    this.applyBadge?.(approvalCounts(n.approvals, n.ignore).pending);
    cx?.notify();
  }

  setAlerts(change, cx) {
    const n = this.netState();
    n.alerts = { ...n.alerts, ...change };
    n.prefsError = null;
    this.saveNetPrefs(p => ({ ...p, alerts: { ...p.alerts, ...change } }), cx);
    cx?.notify();
  }

  /** "Always ignore…" on a pending approval: choose a scope; broad ones show what they'd hide first. */
  addIgnore(cx, entry) {
    const n = this.netState();
    cx.spawn(async cx => {
      const pv = ignorePreview(entry, { approvals: n.approvals, activity: n.entries });
      const yes = await this.confirm({
        title: `Always ignore ${describeIgnore(entry).split(" · ")[0]}?`,
        detail: [
          `Scope: ${describeIgnore(entry)}.`,
          `Hides now: ${pv.approvals} pending approval${pv.approvals === 1 ? "" : "s"}${pv.activityHosts.length ? `; in Activity it would mark ${pv.activityHosts.slice(0, 5).join(", ")}${pv.activityHosts.length > 5 ? ` and ${pv.activityHosts.length - 5} more` : ""} as ignored (they stay visible there)` : ""}.`,
          "This only changes what this panel shows and counts. It is not a network rule: nothing is allowed, blocked, approved or dismissed in Docker. The requests stay blocked, and they stay in Docker's approval queue (sbx policy approval ls) until Docker drops them or you dismiss them.",
          "Show ignored lists them; the ignore list lets you edit or remove entries.",
        ].join("\n\n"),
        confirmLabel: "Ignore", danger: entry.kind === "multi" || (!entry.sandbox && !entry.port),
      });
      if (!yes) return;
      this.putIgnore(entry, cx);
      n.igChoose = null;
      n.igResult = { ok: true, text: `Ignoring ${describeIgnore(entry)}. Nothing changed in Docker.` };
      cx.notify();
    });
  }

  putIgnore(entry, cx) {
    const n = this.netState();
    this.saveIgnore([...n.ignore.filter(e => ignoreKey(e) !== ignoreKey(entry)), { ...entry, id: null, createdAt: Date.now() }], cx);
  }

  removeIgnore(cx, e) {
    const n = this.netState();
    n.igUndo = e;
    this.saveIgnore(n.ignore.filter(x => x.id !== e.id), cx);
    const back = splitApprovals(n.approvals, [e]).ignored.length;
    n.igResult = { ok: true, text: `No longer ignoring ${describeIgnore(e)}.${back ? ` ${back} request${back === 1 ? "" : "s"} still pending in Docker ${back === 1 ? "is" : "are"} back under Pending.` : ""}` };
  }

  saveIgnoreForm(cx) {
    const n = this.netState(), f = n.igForm;
    const e = makeIgnore({ host: n.inputs.igHost.value(), port: n.inputs.igPort.value().trim().replace(/^any$/i, ""), protocol: f.protocol, sandbox: f.sandbox }, f.edit?.createdAt ?? Date.now(), f.edit?.id ?? null);
    if (e.error) { f.error = e.error; cx.notify(); return; }
    if (n.ignore.some(x => ignoreKey(x) === ignoreKey(e) && x.id !== e.id)) { f.error = "That entry is already in the list."; cx.notify(); return; }
    if (!f.edit) { n.igForm = null; return this.addIgnore(cx, e); }
    this.saveIgnore(n.ignore.map(x => (x.id === e.id ? e : x)), cx);
    n.igForm = null; n.igResult = { ok: true, text: `Updated: ${describeIgnore(e)}.` };
    cx.notify();
  }

  openIgnoreForm(cx, edit = null) {
    const n = this.netState();
    n.inputs.igHost.set_value(edit?.host ?? ""); n.inputs.igPort.set_value(edit?.port ? String(edit.port) : "");
    n.igForm = { edit, protocol: edit?.protocol ?? null, sandbox: edit?.sandbox ?? null, error: null };
    cx.notify();
  }

  /** Separate, explicit choice: dismiss ignored requests in Docker too (Docker asks again next time). */
  dismissIgnored(cx, items) {
    const n = this.netState();
    const can = items.filter(x => x.approval.options.some(o => o.id === "dismiss"));
    if (!can.length) return;
    cx.spawn(async cx => {
      const yes = await this.confirm({
        title: `Dismiss ${can.length} ignored request${can.length === 1 ? "" : "s"} in Docker?`,
        detail: `${can.slice(0, 8).map(x => x.approval.title).join("\n")}${can.length > 8 ? `\n… and ${can.length - 8} more` : ""}\n\nThis answers "Dismiss" in Docker's queue (sbx policy approval respond … --option dismiss). They stay blocked, and Docker asks again the next time the sandbox tries. Your ignore list isn't changed.`,
        confirmLabel: "Dismiss in Docker",
      });
      if (!yes) return;
      let done = 0;
      for (const x of can) { try { const r = await this.sbx(respondArgv(x.approval, "dismiss"), TIMEOUTS.info); if (r.code === 0) done++; } catch { /* counted below */ } }
      await this.loadApprovals(cx);
      n.igResult = { ok: done === can.length, text: `Dismissed ${done} of ${can.length} in Docker.` };
      cx.notify();
    });
  }

  /** Entering the Network section (and Refresh there): loads what it shows. */
  enterNetwork(cx) {
    const n = this.netState();
    // Called from a click or a render: their cx isn't valid after an await, so the loads run in cx.spawn.
    cx.spawn(async cx => this.loadActivity(cx, true));
    cx.spawn(async cx => this.loadRules(cx));
    cx.spawn(async cx => this.loadApprovals(cx));
    n.check.result = n.check.result ?? null;
  }

  /** 1-second tick from main.js: activity at the chosen interval, only while shown; approvals every 30 s. */
  networkTick(cx) {
    const n = this.net;
    if (this.caps.approvals?.available !== false && Date.now() - (n?.lastApprovals ?? 0) > 30_000) this.loadApprovals(cx);
    if (!n || this.section !== "network" || n.paused || n.view !== "activity") return;
    if (Date.now() - n.lastLog >= this.settings.monitorSeconds * 1000) this.loadActivity(cx);
  }

  idNames() { return new Map((this.sandboxes ?? []).filter(s => s.id).map(s => [s.id, s.name])); }

  async loadActivity(cx, force = false) {
    const n = this.netState();
    if (n.loadingLog || (!force && n.paused) || this.caps.policyLog?.available === false) return;
    n.loadingLog = true; n.lastLog = Date.now();
    try {
      const r = await this.sbx(["--no-input", "policy", "log", "--json", "--limit", String(this.settings.monitorLimit)], TIMEOUTS.list);
      if (r.code !== 0) n.logError = cleanForDisplay(r.stderr || r.stdout, 300) || `sbx policy log exited ${r.code}`;
      else {
        const snap = parseLog(r.stdout, this.idNames());
        n.entries = mergeActivity(n.entries, snap, { limit: this.settings.monitorLimit * 2, clearedAt: n.clearedAt });
        n.updatedAt = snap.updatedAt; n.logError = null;
        // A destination blocked since approvals were last read may have queued a new approval: read them now
        // so the counts match the toolbar badge (which reads the queue on its own) instead of up to 30 s later.
        const newest = Math.max(0, ...snap.entries.filter(e => e.result === "blocked").map(e => Date.parse(e.lastSeen) || 0));
        if (newest > (n.lastApprovals ?? 0)) cx.spawn(async cx => this.loadApprovals(cx));
      }
    } catch (e) { n.logError = cleanForDisplay(String(e?.message ?? e), 200); }
    finally { n.loadingLog = false; cx.notify(); }
  }

  async loadRules(cx) {
    const n = this.netState();
    if (this.caps.policyRules?.available === false) return;
    const argv = ["--no-input", "policy", "ls", ...(n.scope !== "all" && n.scope !== "global" ? [n.scope] : []), "--json"];
    try {
      const r = await this.sbx(argv, TIMEOUTS.list);
      if (r.code !== 0) { n.rulesError = cleanForDisplay(r.stderr || r.stdout, 300); n.rules = null; }
      else { n.rules = parsePolicy(r.stdout).rules.filter(x => x.network); n.rulesError = null; }
    } catch (e) { n.rulesError = cleanForDisplay(String(e?.message ?? e), 200); }
    cx.notify();
  }

  async loadApprovals(cx) {
    const n = this.netState();
    n.lastApprovals = Date.now();
    if (this.caps.approvals?.available === false) return;
    await this.loadNetPrefs(); // the shared ignore list and alerts first (another copy may have changed them)
    try {
      const r = await this.sbx(["--no-input", "policy", "approval", "ls", "--json"], TIMEOUTS.list);
      if (r.code !== 0) n.approvalsError = cleanForDisplay(r.stderr || r.stdout, 300);
      else { n.approvals = parseApprovals(r.stdout); n.approvalsError = null; }
    } catch (e) { n.approvalsError = cleanForDisplay(String(e?.message ?? e), 200); }
    if (n.approvalsError) this.applyBadge?.(approvalCounts(n.approvals, n.ignore).pending);
    else this.noteApprovals?.(splitApprovals(n.approvals, n.ignore).visible, n.alerts);
    cx.notify();
  }

  // ---- drawing ----------------------------------------------------------------------------

  renderNetwork(t, _rows, _stale, cx) {
    const n = this.netState();
    if (!n.lastLog && !n.loadingLog) this.enterNetwork(cx);
    const pending = approvalCounts(n.approvals, n.ignore).pending;
    const views = VIEWS.map(v => (v.id === "approvals" && pending ? { ...v, count: pending } : v));
    const body = v_flex().id("network").flex_1().min_h(0);
    body.child(h_flex().flex_none().px(14).py(6).gap(8).items_center().border_b_1().border_color(t.border)
      .child(div().flex_1().min_w(0).child(this.subTabs(t, "net-views", views, n.view, (id, cx) => { n.view = id; cx.notify(); }))));
    const inner = v_flex().id("net-body").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(10).gap(8);
    if (n.view === "activity") this.renderActivity(t, inner, n);
    else if (n.view === "rules") this.renderRules(t, inner, n);
    else if (n.view === "approvals") this.renderApprovals(t, inner, n);
    else this.renderCheck(t, inner, n);
    return body.child(inner);
  }

  subTabs(t, id, items, current, onSelect) {
    return h_flex().id(id).gap(4).flex_wrap().role("tab_list").children(items.map((it, i) =>
      chip(t, `${id}-${it.id}`, it.count ? `${it.label} · ${it.count}` : it.label, current === it.id, (_e, cx) => onSelect(it.id, cx), { position: i + 1, size: items.length })));
  }

  sandboxChips(t, id, current, onSelect, { allLabel = "All sandboxes" } = {}) {
    const names = (this.sandboxes ?? []).map(s => s.name);
    const items = [{ id: null, label: allLabel }, ...names.map(x => ({ id: x, label: x }))];
    return h_flex().gap(4).flex_wrap().children(items.map((it, i) => chip(t, `${id}-${it.id ?? "all"}`, it.label, current === it.id, (_e, cx) => onSelect(it.id, cx), { position: i + 1, size: items.length })));
  }

  renderActivity(t, body, n) {
    if (this.caps.policyLog?.available === false) return body.child(statusLine(t, "log-na", "warning", this.caps.policyLog.reason));
    body.child(div().text_size(11).text_color(t.dim).child("From Docker's policy log (sbx policy log): each line is a destination with how often it was allowed or blocked, first and last seen. It isn't a per-request log, it has no request contents, and it only covers traffic Docker's proxies saw. Clear display only hides lines in this panel: Docker's log isn't changed or deleted. Undo brings back exactly what was hidden; Restore history re-reads what Docker's log still holds (it keeps a limited number of destinations)."));
    body.child(h_flex().gap(6).items_center().flex_wrap()
      .child(button(t, "log-pause", n.paused ? "Resume" : "Pause", (_e, cx) => { n.paused = !n.paused; if (!n.paused) cx.spawn(async cx => this.loadActivity(cx, true)); cx.notify(); }, { a11y: n.paused ? "Resume automatic refresh" : "Pause automatic refresh" }))
      .child(button(t, "log-now", "Refresh now", (_e, cx) => cx.spawn(async cx => this.loadActivity(cx, true)), { kind: "ghost" }))
      .child(button(t, "log-clear", "Clear display", (_e, cx) => { clearHistory(n); cx.notify(); }, { kind: "ghost", a11y: "Clear the display (Docker's log is kept)" }))
      .children([n.undo ? button(t, "log-undo", "Undo clear", (_e, cx) => { undoClear(n); cx.notify(); }, { kind: "secondary", a11y: "Undo clearing the display" }) : null].filter(Boolean))
      .children([n.clearedAt ? button(t, "log-restore", "Restore history", (_e, cx) => { restoreHistory(n); cx.spawn(async cx => this.loadActivity(cx, true)); cx.notify(); }, { kind: "ghost", tooltip: "Show again everything Docker's policy log still holds." }) : null].filter(Boolean))
      .child(div().flex_1())
      .children([n.loadingLog ? spinner(t) : null].filter(Boolean))
      .child(div().text_size(11).text_color(t.dim).child(n.paused ? "Paused" : `Every ${this.settings.monitorSeconds} s while shown${n.lastLog ? ` · read ${ago(new Date(n.lastLog).toISOString())}` : ""}`)));
    body.child(h_flex().gap(8).items_center().flex_wrap()
      .child(div().w(260).child(textInput(t, n.inputs.query, { a11y: "Filter activity by host or rule" })))
      .child(h_flex().gap(4).children(["all", "allowed", "blocked"].map((r, i) => chip(t, `log-r-${r}`, { all: "All", allowed: "Allowed", blocked: "Blocked" }[r], n.filter.result === r, (_e, cx) => { n.filter.result = r; cx.notify(); }, { position: i + 1, size: 3 })))));
    body.child(this.sandboxChips(t, "log-sb", n.filter.sandbox, (id, cx) => { n.filter.sandbox = id; cx.notify(); }));
    if (n.logError) body.child(statusLine(t, "log-err", "error", `sbx policy log failed: ${n.logError}`));
    const shown = filterActivity(n.entries, { ...n.filter, query: n.inputs.query.value() });
    if (!shown.length) body.child(div().py(16).text_color(t.muted).text_size(12).child(n.entries.length ? "Nothing matches the filters." : n.clearedAt ? "Cleared. New activity appears here; Undo clear or Restore history brings back older lines." : n.lastLog ? "No network activity recorded by sbx yet." : "Loading…"));
    body.children(shown.map(e => h_flex().id(`log-${e.key}`).gap(8).items_start().py(3).border_b_1().border_color(t.border).text_size(12)
      .child(div().mt(5).child(div().w(8).h(8).rounded(4).bg(e.result === "blocked" ? t.blocked : t.ansi2)))
      .child(v_flex().flex_1().min_w(0)
        .child(h_flex().gap(6).items_center().child(div().font_semibold().truncate().child(e.host)).child(div().text_color(t.dim).child(e.result === "blocked" ? "blocked" : "allowed"))
          .children([ignoredBy(n.ignore, activityTarget(e)) ? div().text_size(11).text_color(t.dim).child("· ignored in Approvals") : null].filter(Boolean)))
        .child(div().text_size(11).text_color(t.muted).child([e.sandbox, e.reason, e.rule ? `rule ${e.rule}` : null, e.proxy ? PROXY_LABEL[e.proxy] ?? e.proxy : null].filter(Boolean).join(" · "))))
      .child(v_flex().items_end().flex_none().text_size(11).text_color(t.dim)
        .child(`${e.count}×${e.delta ? ` (+${e.delta})` : ""}`).child(ago(e.lastSeen)))
      // A block rule wins over any allow (verified live), so Allow… is offered only when nothing but
      // the fallback blocked it; a rule's block points to that rule instead.
      .children([e.result !== "blocked" || this.caps.policyRules?.available === false ? null
        : e.rule && e.rule !== "default-deny-all"
          ? button(t, `log-rule-${e.key}`, "See rule", (_e, cx) => { n.view = "rules"; n.openRule = e.rule; cx.notify(); }, { kind: "ghost", a11y: `See the rule that blocked ${e.host}`, tooltip: "A block rule stopped this; an allow rule wouldn't override it." })
          : button(t, `log-allow-${e.key}`, "Allow…", (_e, cx) => this.prefillRule(cx, "allow", e.host, this.sandboxes?.some(s => s.name === e.sandbox) ? e.sandbox : null), { kind: "ghost", a11y: `Allow ${e.host}` })].filter(Boolean))));
    return body;
  }

  prefillRule(cx, decision, resource, sandbox) {
    const n = this.netState();
    n.view = "rules"; n.form.decision = decision; n.form.sandbox = sandbox; n.form.errors = []; n.form.result = null;
    n.inputs.resources.set_value(resource);
    cx.notify();
  }

  renderRules(t, body, n) {
    if (this.caps.policyRules?.available === false) return body.child(statusLine(t, "rules-na", "warning", this.caps.policyRules.reason));
    // ---- add a rule
    const f = n.form;
    const built = buildRule({ decision: f.decision, resources: n.inputs.resources.value(), sandbox: f.sandbox, protocols: f.protocols });
    body.child(card(t, "rule-add", "Add a rule", [
      field(t, "rule-decision", "Decision", h_flex().gap(4)
        .child(chip(t, "rule-allow", "Allow", f.decision === "allow", (_e, cx) => { f.decision = "allow"; cx.notify(); }, { position: 1, size: 2 }))
        .child(chip(t, "rule-deny", "Block", f.decision === "deny", (_e, cx) => { f.decision = "deny"; cx.notify(); }, { position: 2, size: 2 }))),
      field(t, "rule-res", "Destinations", textInput(t, n.inputs.resources, { a11y: "Hosts, patterns, IP addresses or CIDRs, separated by commas" }),
        { hint: "host, host:port, *.domain (one level), **.domain (domain and all subdomains), IP, CIDR, [IPv6]:port. Without a port: every port." }),
      field(t, "rule-scope", "Applies to", this.sandboxChips(t, "rule-sb", f.sandbox, (id, cx) => { f.sandbox = id; cx.notify(); }, { allLabel: "All sandboxes (global)" })),
      field(t, "rule-proto", "Protocol", h_flex().gap(12)
        .child(checkbox(t, "rule-tcp", f.protocols.includes("tcp"), (on, cx) => { f.protocols = on ? [...new Set([...f.protocols, "tcp"])] : f.protocols.filter(p => p !== "tcp"); cx.notify(); }, "TCP"))
        .child(checkbox(t, "rule-udp", f.protocols.includes("udp"), (on, cx) => { f.protocols = on ? [...new Set([...f.protocols, "udp"])] : f.protocols.filter(p => p !== "udp"); cx.notify(); }, "UDP")),
        { hint: `None checked: sbx's default (${f.decision === "deny" ? "TCP and UDP for blocks" : "TCP for allows"}).` }),
      ...(n.inputs.resources.value().trim() && built.errors.length ? built.errors.map((e, i) => statusLine(t, `rule-e${i}`, "error", e)) : []),
      ...(!built.errors.length ? rulePreview(built).map((l, i) => statusLine(t, `rule-p${i}`, "info", l)) : []),
      ...(n.inputs.resources.value().trim() ? built.warnings.map((w, i) => statusLine(t, `rule-w${i}`, "warning", w.text)) : []),
      ...(f.result ? [statusLine(t, "rule-res-msg", f.result.ok ? "success" : "error", f.result.text)] : []),
      h_flex().gap(8).items_center()
        .child(button(t, "rule-submit", f.busy ? "Adding…" : f.decision === "deny" ? "Review and block…" : "Review and allow…", (_e, cx) => this.addRule(cx), { kind: "primary", disabled: f.busy || !!built.errors.length }))
        .children([f.busy ? spinner(t) : null].filter(Boolean)),
    ]));
    // ---- list
    body.child(h_flex().gap(8).items_center().pt(6)
      .child(div().font_semibold().text_size(13).child("Rules"))
      .child(div().flex_1())
      .child(button(t, "rules-reload", "Reload", (_e, cx) => cx.spawn(async cx => this.loadRules(cx)), { kind: "ghost" })));
    const scopes = [{ id: "all", label: "All rules" }, ...(this.sandboxes ?? []).map(s => ({ id: s.name, label: `Effective for ${s.name}` }))];
    body.child(h_flex().gap(4).flex_wrap().children(scopes.map((s, i) => chip(t, `rules-scope-${s.id}`, s.label, n.scope === s.id, (_e, cx) => { n.scope = s.id; n.rules = null; cx.spawn(async cx => this.loadRules(cx)); }, { position: i + 1, size: scopes.length }))));
    body.child(div().text_size(11).text_color(t.dim).child(n.scope === "all"
      ? "Global rules apply to every sandbox; sandbox rules only to theirs. A block wins over an allow in any scope. Anything no rule allows is blocked (the fallback)."
      : `What applies to ${n.scope}: global rules plus its own (sbx policy ls ${n.scope}). Use "Check a destination" for a definite answer.`));
    if (n.rulesError) body.child(statusLine(t, "rules-err", "error", `sbx policy ls failed: ${n.rulesError}`));
    if (!n.rules) return body.child(h_flex().gap(6).items_center().text_color(t.muted).child(spinner(t)).child("Loading rules…"));
    // Search the stored rules. Text, wildcard and CIDR matches say which rules *name* a
    // destination; whether it's allowed is answered by Docker in "Check a destination".
    const rf = n.rf, q = n.inputs.ruleQuery.value().trim(), port = n.inputs.rulePort.value().trim().replace(/^any$/i, "");
    const portBad = port && !(/^\d{1,5}$/.test(port) && +port >= 1 && +port <= 65535);
    const matched = filterRules(n.rules, { query: q, port: portBad ? null : port || null, ...rf }, ruleSource);
    const how = new Map(matched.map(m => [m.rule.id, m.how]));
    const chipRow = (id, label, opts, cur, set) => h_flex().gap(4).items_center().flex_wrap().child(div().w(70).text_size(11).text_color(t.dim).child(label))
      .children(opts.map(([v, l], k) => chip(t, `${id}-${l}`, l, cur === v, (_e, cx) => { set(v); cx.notify(); }, { position: k + 1, size: opts.length })));
    const sources = [...new Set(n.rules.map(ruleSource))];
    const filtered = !!(q || port || Object.values(rf).some(v => v));
    body.child(card(t, "rules-search", "Search rules", [
      h_flex().gap(6).items_center()
        .child(div().flex_1().min_w(0).child(textInput(t, n.inputs.ruleQuery, { a11y: "Search rules by host, pattern, IP or CIDR" })))
        .child(div().text_size(11).text_color(t.dim).child("Port")).child(textInput(t, n.inputs.rulePort, { width: 70, a11y: "Port" })),
      chipRow("rf-dec", "Decision", [[null, "Any"], ["allow", "Allow"], ["deny", "Block"]], rf.decision, v => (rf.decision = v)),
      chipRow("rf-scope", "Scope", [[null, "Any"], ["global", "Global"], ["sandbox", "Sandbox"]], rf.scope, v => (rf.scope = v)),
      chipRow("rf-proto", "Protocol", [[null, "Any"], ["tcp", "TCP"], ["udp", "UDP"]], rf.protocol, v => (rf.protocol = v)),
      chipRow("rf-src", "Source", [[null, "Any"], ...sources.map(x => [x, x])], rf.source, v => (rf.source = v)),
      chipRow("rf-sb", "Sandbox", [[null, "Any"], ...(this.sandboxes ?? []).map(x => [x.name, x.name])], rf.sandbox, v => (rf.sandbox = v)),
      ...(portBad ? [statusLine(t, "rf-port-err", "error", "Ports are 1–65535, or empty for any.")] : []),
      h_flex().gap(8).items_center()
        .child(div().text_size(12).child(`${matched.length} of ${n.rules.length} rules`))
        .child(div().flex_1())
        .children([filtered ? button(t, "rf-clear", "Clear filters", (_e, cx) => { n.inputs.ruleQuery.set_value(""); n.inputs.rulePort.set_value(""); n.rf = { decision: null, scope: null, protocol: null, source: null, sandbox: null }; cx.notify(); }, { kind: "ghost" }) : null].filter(Boolean))
        .children([q && this.caps.policyCheck?.available !== false ? button(t, "rf-check", "Check with Docker…", (_e, cx) => { n.inputs.target.set_value(q + (port && !portBad && !/:\d+$/.test(q) ? `:${port}` : "")); n.check.sandbox = rf.sandbox; n.view = "check"; cx.notify(); }, { kind: "ghost", tooltip: "Ask sbx whether this destination is allowed (sbx policy check)." }) : null].filter(Boolean)),
      div().text_size(11).text_color(t.dim).child("Searches the rules' stored text. \"Pattern\" and \"range\" mean a wildcard or CIDR names the destination; a block elsewhere can still win. For the actual decision, use Check with Docker."),
    ]));
    const shownRules = n.rules.filter(r => how.has(r.id));
    const groups = [["Blocks", shownRules.filter(r => r.decision === "deny" && !r.fallback)], ["Allows", shownRules.filter(r => r.decision === "allow")], ["Fallback", shownRules.filter(r => r.fallback)]];
    if (!shownRules.length) body.child(div().py(10).text_color(t.muted).text_size(12).child("No stored rule matches. The fallback blocks anything no rule allows; Check with Docker for a definite answer."));
    n.ruleHow = how;
    for (const [label, list] of groups) {
      if (!list.length) continue;
      body.child(div().pt(4).text_size(12).text_color(t.muted).font_semibold().child(`${label} (${list.length})`));
      body.children(list.map(r => this.renderRuleRow(t, r)));
    }
    return body;
  }

  renderRuleRow(t, r) {
    const open = this.net.openRule === r.id;
    const removable = r.editable && !r.fallback && r.origin !== "org";
    return v_flex().id(`rule-${r.id}`).gap(2).py(4).border_b_1().border_color(t.border).text_size(12)
      .child(h_flex().gap(8).items_center().cursor_pointer().on_click((_e, cx) => { this.net.openRule = open ? null : r.id; cx.notify(); })
        .child(div().w(8).h(8).rounded(4).bg(r.decision === "deny" ? t.blocked : t.ansi2))
        .child(div().flex_1().min_w(0).truncate().child(r.fallback ? "Everything else (no rule allows it)" : r.resources.slice(0, 4).join(", ") + (r.resources.length > 4 ? ` +${r.resources.length - 4} more` : "")))
        .children([this.net.ruleHow?.get(r.id)?.has("pattern") || this.net.ruleHow?.get(r.id)?.has("cidr") ? div().text_size(10).px(4).rounded(3).bg(t.hover).text_color(t.muted).child(this.net.ruleHow.get(r.id).has("cidr") ? "range" : "pattern") : null].filter(Boolean))
        .child(div().text_size(11).text_color(t.dim).flex_none().child(`${ruleScopeText(r)} · ${ruleSource(r)}${r.protocols.length ? ` · ${r.protocols.join("/").toUpperCase()}` : ""}`))
        .children([removable ? button(t, `rule-rm-${r.id}`, "Remove…", (_e, cx) => { cx.stop_propagation(); this.removeRule(cx, r); }, { kind: "ghost", a11y: `Remove rule ${r.name}` }) : null].filter(Boolean)))
      .children([open ? v_flex().pl(16).gap(2).text_size(11).text_color(t.muted)
        .child(`Rule ${r.name}${r.policyId ? ` in ${r.policyId}` : ""}; ${r.status}${r.editable ? "" : "; not editable here"}${r.reason ? `. ${r.reason}` : ""}`)
        .child(div().font_family("monospace").child(r.resources.join("\n"))) : null].filter(Boolean));
  }

  addRule(cx) {
    const n = this.netState(), f = n.form;
    const b = buildRule({ decision: f.decision, resources: n.inputs.resources.value(), sandbox: f.sandbox, protocols: f.protocols }, { validSandbox: s => (this.sandboxes ?? []).some(x => x.name === s) });
    if (b.errors.length) { f.errors = b.errors; cx.notify(); return; }
    cx.spawn(async cx => {
      const broad = b.warnings.some(w => w.broad);
      const yes = await this.confirm({
        title: `${b.decision === "deny" ? "Block" : "Allow"} ${b.resources.length === 1 ? b.resources[0] : `${b.resources.length} destinations`}?`,
        detail: [...rulePreview(b), ...b.warnings.map(w => w.text), `Command: sbx ${b.argv.filter(a => a !== "--no-input").join(" ")}`].join("\n\n"),
        confirmLabel: broad ? "Allow anyway" : b.decision === "deny" ? "Block" : "Allow", danger: broad,
      });
      if (!yes) return;
      f.busy = true; f.result = null; cx.notify();
      try {
        const r = await this.sbx(b.argv, TIMEOUTS.info);
        if (r.code !== 0) f.result = { ok: false, text: `sbx refused: ${cleanForDisplay(r.stderr || r.stdout, 300)}` };
        else {
          // Verify: the rule is listed now.
          await this.loadRules(cx);
          const listed = (n.rules ?? []).some(x => x.decision === b.decision && b.resources.every(res => x.resources.includes(res)));
          f.result = listed ? { ok: true, text: `Added. ${b.sandbox ? `Applies to ${b.sandbox} right away.` : "Applies to every sandbox right away."}` } : { ok: false, text: "sbx accepted it, but the rule isn't in sbx policy ls yet. Reload to check." };
          if (listed) n.inputs.resources.set_value("");
        }
      } catch (e) { f.result = { ok: false, text: cleanForDisplay(String(e?.message ?? e), 200) }; }
      f.busy = false; cx.notify();
    });
  }

  removeRule(cx, rule) {
    cx.spawn(async cx => {
      const n = this.netState();
      const yes = await this.confirm({
        title: `Remove this ${rule.decision === "deny" ? "block" : "allow"} rule?`,
        detail: `${rule.resources.join(", ")}\n\n${ruleScopeText(rule)}; ${ruleSource(rule)}.\n\n${rule.decision === "deny" ? "These destinations may become reachable if another rule allows them." : "Sandboxes lose access to these destinations unless another rule allows them."}${rule.createdVia === "default" ? "\n\nThis is one of sbx's default rules; agents may need it to sign in or install packages." : ""}`,
        confirmLabel: "Remove rule", danger: rule.decision === "deny" || rule.createdVia === "default",
      });
      if (!yes) return;
      try {
        const r = await this.sbx(removeRuleArgv(rule), TIMEOUTS.info);
        await this.loadRules(cx);
        const gone = !(n.rules ?? []).some(x => x.id === rule.id);
        n.form.result = r.code === 0 && gone ? { ok: true, text: `Removed ${rule.resources.slice(0, 3).join(", ")}.` } : { ok: false, text: r.code !== 0 ? `sbx refused: ${cleanForDisplay(r.stderr || r.stdout, 300)}` : "sbx exited successfully but the rule is still listed." };
      } catch (e) { n.form.result = { ok: false, text: cleanForDisplay(String(e?.message ?? e), 200) }; }
      cx.notify();
    });
  }

  renderApprovals(t, body, n) {
    if (this.caps.approvals?.available === false) return body.child(statusLine(t, "appr-na", "warning", this.caps.approvals.reason));
    body.child(div().text_size(11).text_color(t.dim).child("When your policy asks for approval, a blocked destination waits here (sbx policy approval ls). The request that triggered it was already blocked; after you allow it, the agent or tool has to try again. Only the options Docker offers are shown."));
    const split = splitApprovals(n.approvals, n.ignore);
    const views = [{ id: "pending", label: "Pending", count: split.visible.length }, { id: "ignored", label: "Show ignored", count: split.ignored.length }, { id: "list", label: "Ignore list", count: n.ignore.length }];
    body.child(h_flex().gap(6).items_center().flex_wrap()
      .child(this.subTabs(t, "appr-views", views.map(v => ({ ...v, count: v.count || null })), n.apView, (id, cx) => { n.apView = id; n.igChoose = null; cx.notify(); }))
      .child(div().flex_1())
      .child(button(t, "appr-reload", "Reload", (_e, cx) => cx.spawn(async cx => this.loadApprovals(cx)), { kind: "ghost" })));
    // The same switches as Settings › Network approval alerts, where people look for them.
    body.child(h_flex().gap(12).items_center().flex_wrap()
      .child(div().text_size(12).text_color(t.muted).child("Alert me about new approvals:"))
      .child(checkbox(t, "appr-alert-chime", n.alerts?.chime === true, (on, cx) => this.setAlerts({ chime: on }, cx), "Sound", { a11y: "Play a sound when a network approval is waiting" }))
      .child(checkbox(t, "appr-alert-toast", n.alerts?.toast === true, (on, cx) => this.setAlerts({ toast: on }, cx), "Notification", { a11y: "Show a notification when a network approval is waiting" })));
    if (n.prefsError) body.child(statusLine(t, "appr-alert-error", "error", `Couldn't save the alert setting: ${n.prefsError}`));
    if (n.approvalsError) body.child(statusLine(t, "appr-err", "error", `sbx policy approval ls failed: ${n.approvalsError}`));
    if (n.approvalResult) body.child(statusLine(t, "appr-res", n.approvalResult.ok ? "success" : "error", n.approvalResult.text));
    if (n.igResult) body.child(h_flex().gap(6).items_center().child(div().flex_1().min_w(0).child(statusLine(t, "ig-res", n.igResult.ok ? "success" : "error", n.igResult.text)))
      .children([n.igUndo ? button(t, "ig-undo", "Undo", (_e, cx) => { const e = n.igUndo; n.igUndo = null; this.saveIgnore([...n.ignore, e], cx); n.igResult = { ok: true, text: `Ignoring ${describeIgnore(e)} again.` }; }, { kind: "ghost" }) : null].filter(Boolean)));
    if (n.apView === "list") return this.renderIgnoreList(t, body, n);
    if (n.apView === "ignored") {
      body.child(div().text_size(11).text_color(t.dim).child("Hidden from Pending and from the counts by your ignore list. They're still blocked and still waiting in Docker's queue; nothing was answered. Stop ignoring to see them under Pending again, or dismiss them in Docker."));
      if (!split.ignored.length) return body.child(div().py(16).text_color(t.muted).text_size(12).child("No ignored requests pending in Docker."));
      body.child(h_flex().child(button(t, "ig-dismiss-all", `Dismiss all ${split.ignored.length} in Docker…`, (_e, cx) => this.dismissIgnored(cx, split.ignored), { kind: "ghost", tooltip: "Answers Dismiss in Docker's queue; separate from ignoring." })));
      return body.children(split.ignored.map(({ approval: a, entry: e }) => card(t, `appr-ig-${a.id}`, a.title || a.id, [
        div().text_size(11).text_color(t.dim).child(`${a.sandbox ? `Sandbox ${a.sandbox}` : "Sandbox unknown"}${a.createdAt ? ` · ${ago(a.createdAt)}` : ""} · ignored by: ${describeIgnore(e)}`),
        h_flex().gap(6).flex_wrap()
          .child(button(t, `ig-stop-${a.id}`, "Stop ignoring", (_e, cx) => { this.removeIgnore(cx, e); cx.notify(); }, { kind: "secondary", tooltip: describeIgnore(e) }))
          .child(button(t, `ig-dismiss-${a.id}`, "Dismiss in Docker…", (_e, cx) => this.dismissIgnored(cx, [{ approval: a, entry: e }]), { kind: "ghost" })),
      ])));
    }
    if (!split.visible.length) return body.child(div().py(16).text_color(t.muted).text_size(12).child(split.ignored.length ? `No pending approvals (${split.ignored.length} ignored: Show ignored).` : "No pending approvals."));
    return body.children(split.visible.map(a => card(t, `appr-${a.id}`, a.title || a.id, [
      div().text_size(12).child(safeText(a.detail, { home: home(), max: 400 })),
      div().text_size(11).text_color(t.dim).child(`${a.sandbox ? `Sandbox ${a.sandbox}` : "Sandbox unknown"}${a.createdAt ? ` · ${ago(a.createdAt)}` : ""} · ${a.id}`),
      h_flex().gap(6).flex_wrap().children(a.options.map(o => button(t, `appr-${a.id}-${o.id}`, o.label, (_e, cx) => this.respond(cx, a, o), { kind: o.id === "allow" ? "primary" : "secondary", tooltip: optionMeaning(o.id, a) })))
        .child(button(t, `appr-ig-${a.id}`, "Always ignore…", (_e, cx) => { n.igChoose = n.igChoose === a.id ? null : a.id; cx.notify(); }, { kind: "ghost", tooltip: "Hide requests like this from Pending and the counts. Not a network rule." })),
      ...(n.igChoose === a.id ? [v_flex().gap(4).pl(8).children(ignoreChoices(a).map((c, k) => h_flex().gap(6).items_center()
        .child(button(t, `appr-igc-${a.id}-${k}`, c.label, (_e, cx) => this.addIgnore(cx, c.entry), { kind: k === 0 ? "secondary" : "ghost" }))))
        .child(div().text_size(11).text_color(t.dim).child("Each choice shows what it would hide before it's added. Nothing changes in Docker."))] : []),
    ])));
  }

  renderIgnoreList(t, body, n) {
    body.child(div().text_size(11).text_color(t.dim).child("Destinations you never want to be asked about. Stored by this panel (kept across restarts and upgrades). Ignoring hides matching requests from Pending and the counts; Activity still shows them, marked ignored. It never allows, blocks or dismisses anything in Docker."));
    const f = n.igForm;
    if (f) {
      const h = checkIgnoreHost(n.inputs.igHost.value());
      body.child(card(t, "ig-form", f.edit ? "Edit ignored destination" : "Ignore a destination", [
        field(t, "ig-host", "Host", textInput(t, n.inputs.igHost, { a11y: "Host or pattern to ignore" }), { hint: "Exact name or IP; *.example.com (one level below); **.example.com (the domain and every subdomain).", error: n.inputs.igHost.value().trim() && !h.ok ? h.error : null }),
        field(t, "ig-port", "Port", textInput(t, n.inputs.igPort, { width: 90, a11y: "Port, or empty for any" })),
        field(t, "ig-proto", "Protocol", h_flex().gap(4).children([[null, "Any"], ["tcp", "TCP"], ["udp", "UDP"]].map(([v, l], k) => chip(t, `ig-pr-${l}`, l, f.protocol === v, (_e, cx) => { f.protocol = v; cx.notify(); }, { position: k + 1, size: 3 })))),
        field(t, "ig-sb", "Sandboxes", this.sandboxChips(t, "ig-sb", f.sandbox, (id, cx) => { f.sandbox = id; cx.notify(); }, { allLabel: "Every sandbox" })),
        ...(h.ok && h.broad ? [statusLine(t, "ig-broad", "warning", `Covers ${h.broad}.`)] : []),
        ...(f.error ? [statusLine(t, "ig-err", "error", f.error)] : []),
        h_flex().gap(6).child(button(t, "ig-save", f.edit ? "Save" : "Review and ignore…", (_e, cx) => this.saveIgnoreForm(cx), { kind: "primary" }))
          .child(button(t, "ig-cancel", "Cancel", (_e, cx) => { n.igForm = null; cx.notify(); }, { kind: "ghost" })),
      ]));
    } else body.child(h_flex().child(button(t, "ig-add", "Add a destination…", (_e, cx) => this.openIgnoreForm(cx))));
    if (!n.ignore.length) return body.child(div().py(12).text_color(t.muted).text_size(12).child("Nothing ignored. Use Always ignore… on a pending approval, or add a destination."));
    return body.children(n.ignore.map(e => {
      const hidden = splitApprovals(n.approvals, [e]).ignored.length;
      return h_flex().id(`ig-${e.id}`).gap(8).items_center().py(4).border_b_1().border_color(t.border).text_size(12)
        .child(v_flex().flex_1().min_w(0).child(div().font_family("monospace").truncate().child(`${e.host}${e.port ? `:${e.port}` : ""}`))
          .child(div().text_size(11).text_color(t.dim).child(`${describeIgnore(e)}${hidden ? ` · hiding ${hidden} pending` : ""}`)))
        .child(button(t, `ig-edit-${e.id}`, "Edit…", (_e, cx) => this.openIgnoreForm(cx, e), { kind: "ghost", a11y: `Edit ignored ${e.host}` }))
        .child(button(t, `ig-rm-${e.id}`, "Remove", (_e, cx) => { this.removeIgnore(cx, e); cx.notify(); }, { kind: "ghost", a11y: `Stop ignoring ${e.host}` }));
    }));
  }

  respond(cx, a, o) {
    cx.spawn(async cx => {
      const n = this.netState();
      const yes = await this.confirm({ title: `${o.label}: ${a.title || a.id}?`, detail: optionMeaning(o.id, a), confirmLabel: o.label });
      if (!yes) return;
      const r = await this.answerApproval(cx, a, o);
      n.approvalResult = { ok: r.ok, text: `${r.text}${r.ruleText}` };
      cx.notify();
    });
  }

  /**
   * Answers an approval in Docker and checks the queue and, for Allow, the rule (the tab and the popup).
   * → { ok, text, rule: whether the new allow rule is listed (null: not an allow, or unknown), ruleText }
   */
  async answerApproval(cx, a, o) {
    const n = this.netState();
    const no = text => ({ ok: false, text, rule: null, ruleText: "" });
    try {
      const r = await this.sbx(respondArgv(a, o.id), TIMEOUTS.info);
      await this.loadApprovals(cx);
      if (r.code !== 0) return no(`sbx refused: ${cleanForDisplay(r.stderr || r.stdout, 300)}`);
      if (n.approvals.some(x => x.id === a.id)) return no("sbx answered, but the approval is still pending.");
      const done = { ok: true, text: `${o.label}: done.`, rule: null, ruleText: "" };
      if (o.id !== "allow") return done;
      const l = await this.sbx(["--no-input", "policy", "ls", "--created-via", "approval", "--json"], TIMEOUTS.list).catch(() => null);
      try {
        const rule = l?.code === 0 ? parsePolicy(l.stdout).rules.find(x => x.resources.includes(a.title) && (!a.sandbox || x.sandbox === a.sandbox)) : null;
        return { ...done, rule: !!rule, ruleText: rule ? ` Docker added a rule allowing ${a.title} for ${rule.sandbox ?? "the sandbox"} (see Rules). Retry the request in the sandbox.` : " The rule it should add isn't listed yet; check Rules." };
      } catch { return done; }
    } catch (e) { return no(cleanForDisplay(String(e?.message ?? e), 200)); }
  }

  renderCheck(t, body, n) {
    if (this.caps.policyCheck?.available === false) return body.child(statusLine(t, "check-na", "warning", this.caps.policyCheck.reason));
    const c = n.check;
    body.child(div().text_size(11).text_color(t.dim).child("Asks sbx whether the current rules would allow a destination (sbx policy check network). Nothing is sent to the destination."));
    body.child(field(t, "check-target", "Destination", h_flex().gap(6).items_center()
      .child(div().flex_1().min_w(0).child(textInput(t, n.inputs.target, { a11y: "Destination to check" })))
      .child(button(t, "check-run", c.busy ? "Checking…" : "Check", (_e, cx) => this.runCheck(cx), { kind: "primary", disabled: c.busy }))));
    body.child(field(t, "check-sb", "For", this.sandboxChips(t, "check-sb", c.sandbox, (id, cx) => { c.sandbox = id; cx.notify(); }, { allLabel: "Global rules only" })));
    if (c.error) body.child(statusLine(t, "check-err", "error", c.error));
    if (c.result) {
      const r = c.result;
      body.child(card(t, "check-result", r.allowed ? `Allowed: ${r.target}` : `Blocked: ${r.target}`, [
        statusLine(t, "check-verdict", r.allowed ? "success" : "warning", [r.reason, r.rule ? `Rule: ${r.rule}` : null, r.context ? `(${r.context})` : null].filter(Boolean).join(" ") || (r.allowed ? "A rule allows it." : "No rule allows it.")),
        ...(r.governance ? [statusLine(t, "check-gov", "info", "Your organization's policy is active and takes part in this decision.")] : []),
        ...(!r.allowed && this.caps.policyRules?.available !== false ? [h_flex().child(r.rule && r.denyKind !== "implicit"
          ? button(t, "check-rule", "See the blocking rule", (_e, cx) => { n.view = "rules"; n.openRule = r.rule; cx.notify(); }, { tooltip: "A block rule wins over any allow rule." })
          : button(t, "check-allow", "Allow…", (_e, cx) => this.prefillRule(cx, "allow", r.target, c.sandbox)))] : []),
      ]));
    }
    return body;
  }

  runCheck(cx) {
    const n = this.netState(), c = n.check;
    let argv;
    try { argv = checkArgv(n.inputs.target.value(), c.sandbox); } catch { c.error = "Enter a host, host:port, IP or URL."; cx.notify(); return; }
    cx.spawn(async cx => {
      c.busy = true; c.error = null; cx.notify();
      try {
        const r = await this.sbx(argv, TIMEOUTS.info);
        if (r.code !== 0 && !r.stdout.trim().startsWith("{")) c.error = `sbx policy check failed: ${cleanForDisplay(r.stderr || r.stdout, 300)}`;
        else c.result = parseCheck(r.stdout);
      } catch (e) { c.error = cleanForDisplay(String(e?.message ?? e), 200); }
      c.busy = false; cx.notify();
    });
  }
}
