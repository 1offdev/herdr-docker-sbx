// Sandboxes section: list, rows, selection and bulk actions (mixed into the panel; see main.js).
import { div } from "gpui-kit";
import { v_flex, h_flex, Input } from "gpui-base";
import { home } from "herdr";
import { CONNECTION_LABEL, FILTERS, filterRows, LIFECYCLE_LABEL, rowActions, sortRows, SORTS } from "../lib/model.js";
import { BULK_ACTIONS, bulkSummary } from "../lib/bulk.js";
import { diagnostic } from "../lib/diagnose.js";
import { cleanForDisplay, safeText } from "../lib/redact.js";
import { badge, button, checkbox, chip, dot, spinner } from "../ui.js";

export class SandboxesView {
  renderToolbar(t, narrow) {
    return h_flex().id("toolbar").flex_none().flex_wrap().items_center().gap(6).px(14).py(8).border_b_1().border_color(t.border).role("toolbar")
      .child(Input.new(this.search).w(narrow ? 160 : 220).h(26).px(8).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12)
        .accessibility_label("Search sandboxes by name, agent, workspace or machine"))
      .child(h_flex().gap(4).items_center().role("radio_group").children(FILTERS.map((f, i) =>
        chip(t, `filter-${f.id}`, f.label, this.filter === f.id, (_e, cx) => { this.filter = f.id; cx.notify(); }, { position: i + 1, size: FILTERS.length }))))
      .child(div().flex_1())
      .children([this.caps.create?.available !== false ? button(t, "new-sandbox", "New sandbox…", (_e, cx) => this.openCreate(cx), { kind: "primary", a11y: "Create a new sandbox" }) : null].filter(Boolean))
      .child(button(t, "select-mode", this.selecting ? "Done selecting" : "Select", (_e, cx) => { this.selecting = !this.selecting; if (!this.selecting) this.selected = new Set(); cx.notify(); }, { kind: "ghost", a11y: this.selecting ? "Stop selecting sandboxes" : "Select several sandboxes for one action" }))
      .child(button(t, "sort", `Sort: ${SORTS.find(x => x.id === this.sort).label}`, (_e, cx) => {
        const i = SORTS.findIndex(x => x.id === this.sort);
        this.sort = SORTS[(i + 1) % SORTS.length].id;
        cx.notify();
      }, { kind: "ghost", tooltip: "Change the order", a11y: `Sort order: ${SORTS.find(x => x.id === this.sort).label}. Activate to change.` }));
  }

  renderBanners(t, cx) {
    const items = [];
    const d = this.listError;
    if (d) items.push(this.diagnosticCard(t, "list-error", d, "error"));
    else if (this.machinesError) items.push(this.diagnosticCard(t, "hc-error", this.machinesError, "warning"));
    if (this.ssh && !this.ssh.configured && !this.ssh.missing && this.sandboxes?.length) {
      items.push(this.diagnosticCard(t, "ssh-banner", diagnostic("ssh-not-configured"), "info"));
    }
    for (const n of this.notices) {
      items.push(h_flex().id(`notice-${n.id}`).items_start().gap(8).px(10).py(6).rounded(6).bg(t.raised)
        .child(dot(n.level === "warning" || n.level === "error" ? t.blocked : n.level === "success" ? t.ansi2 : t.dim))
        .child(div().flex_1().min_w(0).text_size(12).child(safeText(n.text, { home: home(), max: 600 })))
        .child(button(t, `dismiss-${n.id}`, "Dismiss", (_e, cx) => { this.notices = this.notices.filter(x => x.id !== n.id); cx.notify(); }, { kind: "ghost" })));
    }
    if (!items.length) return null;
    return v_flex().id("banners").flex_none().gap(6).px(14).py(8).border_b_1().border_color(t.border).role("status").children(items);
  }

  diagnosticCard(t, id, d, level, onFix) {
    const color = level === "error" ? t.blocked : level === "warning" ? t.working : t.dim;
    return v_flex().id(id).gap(4).px(10).py(8).rounded(6).bg(t.raised).border_1().border_color(t.border).role(level === "error" ? "alert" : "note")
      .child(h_flex().items_center().gap(6).child(dot(color)).child(div().font_semibold().text_size(12).child(d.title)))
      .children([d.detail ? div().text_size(12).text_color(t.muted).child(safeText(d.detail, { home: home(), max: 600 })) : null].filter(Boolean))
      .child(h_flex().gap(6).items_center()
        .children([d.fix ? button(t, `${id}-fix`, d.fix.label, (_e, cx) => (onFix ? onFix(d.fix.action, cx) : this.fix(d.fix.action, cx)), { kind: "secondary" }) : null].filter(Boolean))
        .children([d.command ? h_flex().gap(6).items_center()
          .child(div().px(6).py(2).rounded(4).bg(t.background).font_family("monospace").text_size(11).child(d.command))
          .child(button(t, `${id}-copy`, "Copy", (_e, cx) => { cx.write_to_clipboard(d.command); }, { kind: "ghost", a11y: `Copy the command ${d.command}` })) : null].filter(Boolean)));
  }

  fix(action, cx) {
    if (action === "refresh" || action === "retry") this.refresh(cx);
    else this.panelAction(action, cx);
  }

  renderList(t, rows, stale, narrow, cx) {
    const shown = sortRows(filterRows(rows, { query: this.query, filter: this.filter }), this.sort);
    const list = v_flex().id("list").flex_1().min_h(0).overflow_y_scrollbar().role("list").accessibility_label("Docker Sandboxes");
    if (!this.sandboxes) {
      if (this.listError) return list.child(div().p(16).text_color(t.muted).child("Sandboxes can't be listed until the problem above is fixed."));
      return list.child(h_flex().p(16).gap(8).items_center().text_color(t.muted).child(spinner(t)).child("Looking for Docker Sandboxes…"));
    }
    if (!rows.length) {
      return list.child(v_flex().p(16).gap(6).text_color(t.muted)
        .child(div().text_color(t.foreground).child("No Docker Sandboxes yet."))
        .child(div().text_size(12).child("Create one from a terminal, for example `sbx run codex ~/project`. It appears here within a few seconds."))
        .children(stale.length ? [this.renderStale(t, stale)] : []));
    }
    if (!shown.length) {
      return list.child(v_flex().p(16).gap(8).text_color(t.muted)
        .child(`No sandbox matches${this.query ? ` "${this.query}"` : ""}${this.filter !== "all" ? ` in ${FILTERS.find(f => f.id === this.filter).label}` : ""}.`)
        .child(h_flex().child(button(t, "clear-filter", "Show all", (_e, cx) => { this.filter = "all"; this.search.set_value(""); this.query = ""; cx.notify(); }))));
    }
    return v_flex().flex_1().min_h(0)
      .children([this.selecting || this.bulk ? this.renderBulkBar(t, shown, rows) : null].filter(Boolean))
      .child(list.children([...shown.map(r => this.renderRow(t, r, narrow)), stale.length ? this.renderStale(t, stale) : null].filter(Boolean)));
  }

  lifecycleColor(t, s) {
    return { running: t.ansi2, stopped: t.dim, starting: t.working, stopping: t.working, unresponsive: t.blocked, error: t.blocked }[s] ?? t.unknown;
  }

  herdrBadge(t, r) {
    const k = r.registration.kind;
    if (k === "none") return badge(t, `herdr-${r.name}`, t.dim, "Not in Herdr", { tooltip: "This sandbox isn't a Herdr machine." });
    if (k === "conflict") return badge(t, `herdr-${r.name}`, t.blocked, "Name conflict", { tooltip: r.warnings.find(w => w.code === "name-conflict")?.text });
    if (k === "paused") return badge(t, `herdr-${r.name}`, t.dim, "Paused", { tooltip: "Removed from Herdr while stopped; added back when you start it here." });
    const label = CONNECTION_LABEL[r.connection] ?? r.connection ?? "Unknown";
    const color = r.connection === "connected" ? t.ansi2 : r.connection === "connecting" ? t.working : r.lifecycle === "stopped" ? t.dim : t.blocked;
    return badge(t, `herdr-${r.name}`, color, `Herdr: ${label}`, { pulse: r.connection === "connecting", tooltip: `Herdr machine "${r.registration.machine}"${k === "via-sbx-exec" ? " (via sbx exec)" : ""}` });
  }

  sessionsText(r) {
    const s = r.sessions;
    if (!s.terminals && !s.spaces) return null;
    const parts = [];
    if (s.agents) parts.push(`${s.agents} agent${s.agents > 1 ? "s" : ""}${s.working ? ` · ${s.working} working` : ""}${s.blocked ? ` · ${s.blocked} need you` : ""}`);
    const plain = s.terminals - s.agents;
    if (plain > 0) parts.push(`${plain} terminal${plain > 1 ? "s" : ""}`);
    if (!parts.length && s.spaces) parts.push(`${s.spaces} space${s.spaces > 1 ? "s" : ""}`);
    return parts.join(" · ");
  }

  renderRow(t, r, narrow) {
    const op = this.ops[r.name];
    const result = this.results[r.name];
    const open = this.expanded === r.name;
    // Duplicate and Delete live in the expanded details (they open a preview first).
    const actions = rowActions(r, this.caps, !!op).filter(a => a.enabled && a.id !== "duplicate" && a.id !== "delete");
    const primaryId = r.lifecycle === "stopped" ? "start" : r.connection === "connected" ? (r.agentKey ? "agent" : "shell") : r.registration.kind === "none" ? "register" : null;
    const kindOf = id => (id === primaryId ? "primary" : "secondary");
    const sessions = this.sessionsText(r);
    const workspace = r.workspaces[0] ? safeText(r.workspaces[0], { home: home(), max: 120 }) : "no workspace";

    return v_flex().id(`row-${r.name}`).flex_none().gap(6).px(14).py(10).border_b_1().border_color(t.border)
      .role("list_item").accessibility_label(`${r.name}: ${LIFECYCLE_LABEL[r.lifecycle]}, ${r.registration.kind === "none" ? "not in Herdr" : `Herdr ${r.connection ?? r.registration.kind}`}`)
      .when(open, el => el.bg(t.raised))
      .hover(s => (open ? s : s.bg(t.hover)))
      .on_click((_e, cx) => { this.expanded = open ? null : r.name; this.gitTick(cx); cx.notify(); })
      .child(h_flex().items_center().gap(8).min_w(0)
        .children([this.selecting ? checkbox(t, `sel-${r.name}`, this.selected.has(r.name), (on, cx) => { const s = new Set(this.selected); on ? s.add(r.name) : s.delete(r.name); this.selected = s; cx.notify(); }, null, { a11y: `Select ${r.name}` }) : null].filter(Boolean))
        .child(dot(this.lifecycleColor(t, r.lifecycle), { pulse: r.lifecycle === "starting" || r.lifecycle === "stopping" }))
        .child(div().font_semibold().truncate().min_w(0).child(r.name))
        .children([r.agent ? div().flex_none().px(6).h(18).items_center().rounded(4).border_1().border_color(t.border).text_size(11).text_color(t.muted).child(r.agent) : null].filter(Boolean))
        .child(div().flex_1())
        .when(!narrow, el => el.child(badge(t, `docker-${r.name}`, this.lifecycleColor(t, r.lifecycle), LIFECYCLE_LABEL[r.lifecycle] ?? r.lifecycle,
          { pulse: r.lifecycle === "starting" || r.lifecycle === "stopping", tooltip: `Docker: ${r.statusText || r.lifecycle}` })).child(this.herdrBadge(t, r))))
      .when(narrow, el => el.child(h_flex().gap(6).flex_wrap().child(badge(t, `docker-${r.name}`, this.lifecycleColor(t, r.lifecycle), LIFECYCLE_LABEL[r.lifecycle] ?? r.lifecycle)).child(this.herdrBadge(t, r))))
      .child(h_flex().gap(8).min_w(0).text_size(12).text_color(t.dim)
        .child(div().truncate().min_w(0).child(workspace))
        .children([sessions ? div().flex_none().text_color(r.sessions.working || r.sessions.blocked ? t.working : t.dim).child(sessions) : null].filter(Boolean)))
      .children(r.warnings.filter(w => open || ["interrupted", "via-sbx-exec", "name-conflict", "machine-rebuilt", "parent-link"].includes(w.code)).map(w =>
        h_flex().id(`warn-${r.name}-${w.code}`).items_start().gap(6).text_size(12).text_color(t.muted).child(div().mt(5).child(dot(t.working))).child(div().flex_1().min_w(0).child(w.text))))
      .children([op ? h_flex().items_center().gap(8).text_size(12).text_color(t.muted).role("status").child(spinner(t)).child(div().flex_1().min_w(0).child(op.progress ?? "Working…")) : null].filter(Boolean))
      .children([result && !op ? this.renderResult(t, r, result) : null].filter(Boolean))
      .children([open && !op ? this.renderDetails(t, r) : null].filter(Boolean))
      .children([actions.length ? h_flex().gap(6).flex_wrap().children(actions.map(a =>
        button(t, `${a.id}-${r.name}`, a.label, (_e, cx) => { cx.stop_propagation(); this.rowAction(cx, r, a.id); }, { kind: a.id === "delete" ? "ghost" : kindOf(a.id), a11y: `${a.label.replace("…", "")} ${r.name}` }))) : null].filter(Boolean));
  }

  renderResult(t, r, res) {
    const color = res.level === "error" ? t.blocked : res.level === "warning" ? t.working : res.level === "success" ? t.ansi2 : t.dim;
    const d = res.diagnostic;
    return v_flex().gap(4).text_size(12).role(res.level === "error" ? "alert" : "status")
      .child(h_flex().items_start().gap(6)
        .child(div().mt(5).child(dot(color)))
        .child(div().flex_1().min_w(0).child(safeText(res.text, { home: home(), max: 600 })))
        .child(button(t, `clear-${r.name}`, "Dismiss", (_e, cx) => { cx.stop_propagation(); delete this.results[r.name]; cx.notify(); }, { kind: "ghost" })))
      .children([res.next?.length ? h_flex().pl(12).gap(6).flex_wrap().children(res.next.map(n => button(t, `next-${r.name}-${n.id}`, n.label, (_e, cx) => { cx.stop_propagation(); n.terminal ? this.openSbxTerminal(n.argv, n.label.replace(/ \(.*$/, "")) : this.act(cx, r.name, n.id, r); }, { a11y: `${n.label} ${r.name}` }))) : null].filter(Boolean))
      .children([d?.detail && d.detail !== res.text ? div().pl(12).text_color(t.muted).child(safeText(d.detail, { home: home(), max: 600 })) : null].filter(Boolean))
      // Full findings (already redacted: names, fingerprints, counts), expandable and copyable instead of cut.
      .children([res.details?.length ? h_flex().pl(12).gap(6).items_center()
        .child(button(t, `details-${r.name}`, this.openDetails?.[r.name] ? "Hide details" : `Details (${res.details.length})`, (_e, cx) => { cx.stop_propagation(); this.openDetails = { ...(this.openDetails ?? {}), [r.name]: !this.openDetails?.[r.name] }; cx.notify(); }, { kind: "ghost" }))
        .child(button(t, `copy-details-${r.name}`, "Copy details", (_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard([res.text, "", ...res.details].join("\n")); }, { kind: "ghost" })) : null].filter(Boolean))
      .children([res.details?.length && this.openDetails?.[r.name] ? v_flex().pl(12).gap(2).text_size(11).text_color(t.muted).children(res.details.map((l, i) => div().id(`detail-${r.name}-${i}`).child(safeText(l, { home: home(), max: 2000 })))) : null].filter(Boolean))
      .children([d && (d.fix || d.command) ? h_flex().pl(12).gap(6).items_center()
        .children([d.fix ? button(t, `fix-${r.name}`, d.fix.label, (_e, cx) => { cx.stop_propagation(); this.rowFix(r, d.fix.action, cx); }) : null].filter(Boolean))
        .children([d.command ? div().px(6).py(2).rounded(4).bg(t.background).font_family("monospace").text_size(11).child(d.command) : null].filter(Boolean))
        .children([d.command ? button(t, `copy-${r.name}`, "Copy", (_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(d.command); }, { kind: "ghost" }) : null].filter(Boolean)) : null].filter(Boolean));
  }

  rowFix(r, action, cx) {
    if (action === "retry") this.act(cx, r.name, this.results[r.name]?.kind ?? "repair", r);
    else if (["register-install", "update-core", "repair", "restart", "prepare-env"].includes(action)) this.act(cx, r.name, action, r);
    else if (action === "login" && r.machine) this.openLogin(r.machine.name);
    else this.fix(action, cx);
  }

  renderDetails(t, r) {
    const line = (k, v) => h_flex().gap(8).text_size(12).child(div().w(120).flex_none().text_color(t.dim).child(k)).child(div().flex_1().min_w(0).child(v ?? "—"));
    return v_flex().gap(3).py(4).px(10).rounded(6).bg(t.surface).border_1().border_color(t.border)
      .child(line("Docker state", r.statusText || r.lifecycle))
      .child(line("Workspaces", r.workspaces.map(w => safeText(w, { home: home(), max: 200 })).join(", ") || null))
      .child(line("Folder in sandbox", r.folder))
      .child(line("Agent", r.agent ? `${r.agent}${r.resumable ? " (resume supported)" : ""}` : null))
      .child(line("Herdr machine", r.registration.machine ? `${r.registration.machine}${r.machine?.via ? " (via command)" : r.machine ? ` → ${r.machine.target}` : ""}` : "not added"))
      .child(line("Connection", r.connection ? `${(r.connection ?? "").replace(/_/g, " ")}${r.machine?.why ? ` — ${cleanForDisplay(r.machine.why, 160)}` : ""}` : null))
      .child(line("Remote Herdr Core", r.machine?.version ?? null))
      .child(line("Sessions", this.sessionsText(r) ?? "none"))
      .child(line("Last used", r.lastUsedAt ? String(r.lastUsedAt).replace("T", " ").slice(0, 19) : null))
      .child(line("Created", r.createdAt ? String(r.createdAt).replace("T", " ").slice(0, 16) : null))
      .child(this.renderGitSummary(t, r))
      .child(h_flex().gap(6).items_center().pt(4)
        .child(button(t, `git-${r.name}`, "Git and GitHub…", (_e, cx) => { cx.stop_propagation(); this.openGitPage(cx, r.name); }, { a11y: `Git and GitHub settings of ${r.name}` }))
        .children(rowActions(r, this.caps, !!this.ops[r.name]).filter(a => a.id === "duplicate" || a.id === "delete").map(a =>
        button(t, `${a.id}-${r.name}`, a.label, (_e, cx) => { cx.stop_propagation(); this.rowAction(cx, r, a.id); }, { kind: a.id === "delete" ? "danger" : "secondary", disabled: !a.enabled, tooltip: a.reason, a11y: `${a.label.replace("…", "")} ${r.name}` }))))
      .children([r.lifecycle === "running" ? h_flex().gap(8).items_center().pt(4)
        .child(button(t, `check-signin-${r.name}`, "Check sign-in state", (_e, cx) => { cx.stop_propagation(); this.act(cx, r.name, "check-signin", r); }, { kind: "ghost", a11y: `Check the agent sign-in state inside ${r.name}` }))
        .child(div().flex_1().min_w(0).text_size(11).text_color(t.dim).child("Read-only: compares Codex's sign-in files and environment with the previous check. Never shows values.")) : null].filter(Boolean));
  }

  renderStale(t, stale) {
    return v_flex().id("stale").gap(6).px(14).py(10)
      .child(div().text_size(12).font_semibold().text_color(t.muted).child("Herdr machines without a sandbox"))
      .children(stale.map(s => h_flex().id(`stale-${s.machine}`).items_center().gap(8).text_size(12)
        .child(dot(t.dim)).child(div().flex_1().min_w(0).truncate().child(`${s.machine} → ${s.target} (${s.state.replace(/_/g, " ")})`))
        .child(button(t, `forget-${s.machine}`, "Remove…", (_e, cx) => this.panelAction("forget-stale", cx, s.machine), { a11y: `Remove the Herdr machine ${s.machine}` }))));
  }

  renderBulkBar(t, shown, rows) {
    const sel = [...this.selected].filter(n => rows.some(r => r.name === n));
    const b = this.bulk;
    const bar = v_flex().id("bulk").flex_none().gap(6).px(14).py(8).border_b_1().border_color(t.border).bg(t.raised).role("toolbar").accessibility_label("Actions for selected sandboxes");
    if (b?.running) {
      return bar.child(h_flex().gap(8).items_center().text_size(12).role("status").child(spinner(t))
        .child(div().flex_1().min_w(0).child(`${BULK_ACTIONS[b.action].verb}: ${b.current ?? "…"} (${b.index ?? 0} of ${b.total})`))
        .child(button(t, "bulk-cancel", b.cancel ? "Stopping after this one…" : "Stop after this one", (_e, cx) => { b.cancel = true; cx.notify(); }, { kind: "ghost", disabled: !!b.cancel })));
    }
    bar.child(h_flex().gap(6).items_center().flex_wrap()
      .child(div().text_size(12).text_color(t.muted).child(sel.length ? `${sel.length} selected` : "Select sandboxes with the boxes"))
      .child(button(t, "bulk-all", "All shown", (_e, cx) => { this.selected = new Set(shown.map(r => r.name)); cx.notify(); }, { kind: "ghost" }))
      .child(button(t, "bulk-none", "None", (_e, cx) => { this.selected = new Set(); cx.notify(); }, { kind: "ghost", disabled: !sel.length }))
      .child(div().flex_1())
      .children(Object.entries(BULK_ACTIONS).map(([id, a]) => button(t, `bulk-${id}`, id === "delete" ? "Delete…" : a.label, (_e, cx) => this.runBulkAction(cx, id, sel, rows),
        { kind: id === "delete" ? "danger" : "secondary", disabled: !sel.length || this.caps[{ start: "start", stop: "stop", restart: "stop", register: "register", unregister: "unregister", delete: "remove" }[id]]?.available === false, a11y: `${a.label} the ${sel.length} selected sandboxes` }))));
    if (b?.results) {
      bar.child(v_flex().gap(3).pt(4).role("status")
        .child(h_flex().gap(8).items_center().text_size(12).child(div().flex_1().font_semibold().child(`${BULK_ACTIONS[b.action].label}: ${bulkSummary(b.action, b.results)}`))
          .children([b.failed?.length ? button(t, "bulk-retry", `Retry ${b.failed.length} failed`, (_e, cx) => this.runBulkAction(cx, b.action, b.failed, rows)) : null].filter(Boolean))
          .child(button(t, "bulk-dismiss", "Dismiss", (_e, cx) => { this.bulk = null; cx.notify(); }, { kind: "ghost" })))
        .children(b.results.map(x => h_flex().id(`bulk-r-${x.name}`).gap(6).items_start().text_size(12)
          .child(div().mt(5).child(dot(x.outcome === "failed" ? t.blocked : x.outcome === "done" ? t.ansi2 : t.dim)))
          .child(div().w(150).flex_none().truncate().font_semibold().child(x.name))
          .child(div().flex_1().min_w(0).text_color(t.muted).child(safeText(`${x.before && x.after && x.before !== x.after ? `${x.before} → ${x.after}. ` : ""}${x.text}`, { home: home(), max: 400 }))))));
    }
    return bar;
  }
}
