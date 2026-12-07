// MCP section. Mixed into the panel (see main.js); decisions live in lib/mcp.js.
//
// Shows what sbx reports: registrations (`sbx mcp ls`), and which sandboxes list each server
// (`sbx inspect` of each sandbox, read-only). Load and unload act on running sandboxes. Removing a
// registration doesn't unload it in sbx 0.55 (verified), so the panel unloads it from running
// sandboxes first and says which stopped ones still list it. Sign-in and URL registrations run in a
// terminal, because sbx opens a browser and waits there.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState } from "gpui-base";
import { closeOverlay, props, run } from "herdr";
import { addArgv, authArgv, loadArgv, loadedMap, parseMcpInspect, parseMcpList, removeArgv, removePlan, statusText, unloadArgv } from "../lib/mcp.js";
import { parseInspect } from "../lib/create.js";
import { TIMEOUTS } from "../lib/platform.js";
import { cleanForDisplay, redactText } from "../lib/redact.js";
import { button, card, chip, command, field, spinner, statusLine, textInput } from "../ui.js";

const out = r => redactText(cleanForDisplay(r.stderr || r.stdout, 300)).replace(/^error:\s*/i, "");

export class McpView {
  mcpState() {
    if (!this.mcp) {
      const mk = p => InputState.new({ placeholder: p });
      this.mcp = {
        list: null, error: null, loading: false, inspects: [], details: {}, open: null, busy: null, result: null,
        form: { kind: "url" },
        inputs: { name: mk("notion"), url: mk("https://mcp.example.com/mcp"), command: mk("/usr/local/bin/my-mcp-server"), args: mk("arguments separated by spaces"), dir: mk("optional: /srv/data") },
      };
      for (const i of Object.values(this.mcp.inputs)) i.on("change", (_e, cx) => cx.notify());
    }
    return this.mcp;
  }

  // Async work always runs in cx.spawn: a click handler's cx isn't valid after an await.
  enterMcp(cx) { cx.spawn(async cx => this.loadMcp(cx)); }
  mcpAct(cx, ...a) { cx.spawn(async cx => this.mcpRun(cx, ...a)); }

  async loadMcp(cx) {
    const m = this.mcpState();
    if (m.loading || this.caps.mcp?.available === false) return;
    m.loading = true;
    try {
      cx.notify();
      const r = await this.sbx(["--no-input", "mcp", "ls", "--json"], TIMEOUTS.list);
      if (r.code !== 0) m.error = out(r) || `sbx mcp ls exited ${r.code}`;
      else { m.list = parseMcpList(r.stdout); m.error = null; }
      // Which sandboxes list which servers: read-only inspect of each sandbox.
      const rows = this.currentRows?.() ?? [];
      m.inspects = (await Promise.all(rows.map(async row => {
        try {
          const x = await this.sbx(["--no-input", "inspect", row.name, "--json"], TIMEOUTS.info);
          return x.code === 0 ? { ...parseInspect(JSON.parse(x.stdout)), name: row.name, state: row.lifecycle } : null;
        } catch { return null; }
      }))).filter(Boolean);
    } catch (e) { m.error = cleanForDisplay(String(e?.message ?? e), 200); }
    finally { m.loading = false; cx.notify(); }
  }

  async loadMcpDetail(cx, name) {
    const m = this.mcpState();
    try {
      const r = await this.sbx(["--no-input", "mcp", "inspect", name, "--json"], TIMEOUTS.info);
      m.details[name] = r.code === 0 ? parseMcpInspect(r.stdout) : { error: out(r) };
    } catch (e) { m.details[name] = { error: cleanForDisplay(String(e?.message ?? e), 200) }; }
    cx.notify();
  }

  renderMcp(t, _rows, _stale, cx) {
    const m = this.mcpState();
    if (!m.list && !m.loading && !m.error) this.enterMcp(cx);
    const body = v_flex().id("mcp").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(10).gap(8);
    if (this.caps.mcp?.available === false) return body.child(statusLine(t, "mcp-na", "warning", this.caps.mcp.reason));
    body.child(div().text_size(11).text_color(t.dim).child("MCP servers registered with sbx run behind Docker's MCP gateway. A server reaches a sandbox only after it's loaded there (or was in the static set the sandbox was created with). Local command servers run on this computer, not in the sandbox."));
    if (m.result) body.child(statusLine(t, "mcp-result", m.result.ok ? "success" : m.result.level ?? "error", m.result.text));
    const { loadedIn, dangling } = loadedMap(m.inspects, m.list ?? []);

    body.child(h_flex().gap(8).items_center()
      .child(div().font_semibold().text_size(13).child("Registered servers"))
      .child(div().flex_1())
      .children([m.loading ? spinner(t) : null].filter(Boolean))
      .child(button(t, "mcp-reload", "Reload", (_e, cx) => this.enterMcp(cx), { kind: "ghost" })));
    if (m.error) body.child(statusLine(t, "mcp-err", "error", `sbx mcp ls failed: ${m.error}`));
    if (!m.list) body.child(h_flex().gap(6).items_center().text_color(t.muted).child(spinner(t)).child("Loading MCP servers…"));
    else if (!m.list.length) body.child(div().text_size(12).text_color(t.muted).child("No MCP servers registered with sbx."));
    else body.children(m.list.map(s => this.renderMcpRow(t, s, loadedIn.get(s.name) ?? [])));

    if (dangling.length) {
      body.child(div().pt(4).text_size(12).text_color(t.muted).font_semibold().child("Listed by sandboxes, no longer registered"));
      body.child(div().text_size(11).text_color(t.dim).child("sbx keeps a server loaded in a sandbox after its registration is removed. Unload it (the sandbox must be running)."));
      body.children(dangling.map(d => h_flex().id(`mcp-dang-${d.server}-${d.sandbox}`).gap(8).items_center().py(4).border_b_1().border_color(t.border).text_size(12)
        .child(div().flex_1().child(`${d.server} in ${d.sandbox}${d.running ? "" : " (stopped)"}`))
        .children([d.running ? button(t, `mcp-dang-un-${d.server}-${d.sandbox}`, "Unload", (_e, cx) => this.mcpAct(cx, unloadArgv(d.server, d.sandbox), `Unloaded ${d.server} from ${d.sandbox}.`), { kind: "ghost" }) : null].filter(Boolean))));
    }
    body.child(this.renderMcpForm(t, m));
    return body;
  }

  renderMcpRow(t, s, at) {
    const m = this.mcp, open = m.open === s.name, d = m.details[s.name];
    const running = (this.currentRows?.() ?? []).filter(r => r.lifecycle === "running");
    const loadable = running.filter(r => !at.some(x => x.sandbox === r.name));
    const busy = m.busy === s.name;
    return v_flex().id(`mcp-${s.name}`).gap(4).py(6).border_b_1().border_color(t.border).text_size(12)
      .child(h_flex().gap(8).items_center().cursor_pointer().on_click((_e, cx) => { m.open = open ? null : s.name; if (!open && !d) cx.spawn(async cx => this.loadMcpDetail(cx, s.name)); cx.notify(); })
        .child(div().w(8).h(8).rounded(4).bg(s.status === "ready" ? t.ansi2 : t.working))
        .child(div().font_semibold().child(s.name))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(statusText(s)))
        .children([busy ? spinner(t) : null].filter(Boolean)))
      .child(div().text_size(11).text_color(t.muted).child(at.length ? `Loaded in: ${at.map(x => `${x.sandbox}${x.running ? "" : " (stopped)"}${x.static ? " (static)" : ""}`).join(", ")}` : "Not loaded in any sandbox."))
      .children(open ? [
        d ? (d.error ? statusLine(t, `mcp-d-err-${s.name}`, "error", d.error) : v_flex().gap(2).pl(16).text_size(11).text_color(t.muted)
          .children([
            d.command ? div().font_family("monospace").child(`Runs: ${d.command.join(" ")}`) : null,
            d.url ? div().font_family("monospace").child(`Address: ${d.url}`) : null,
            d.headerNames.length ? div().child(`Headers: ${d.headerNames.join(", ")} (values not shown)`) : null,
            div().child(d.requiresOauth ? "Uses sign-in (OAuth)." : "No sign-in."),
          ].filter(Boolean)))
          : h_flex().gap(6).child(spinner(t)).child("Reading sbx mcp inspect…"),
        h_flex().gap(6).flex_wrap().items_center()
          .children(loadable.map(r => button(t, `mcp-load-${s.name}-${r.name}`, `Load into ${r.name}`, (_e, cx) => this.mcpAct(cx, loadArgv(s.name, r.name), `Loaded ${s.name} into ${r.name}. Agents started afterwards see it; a running agent may need a new session.`, s.name), { disabled: busy })))
          .children(at.filter(x => x.running).map(x => button(t, `mcp-unload-${s.name}-${x.sandbox}`, `Unload from ${x.sandbox}`, (_e, cx) => this.mcpAct(cx, unloadArgv(s.name, x.sandbox), `Unloaded ${s.name} from ${x.sandbox}.`, s.name), { kind: "ghost", disabled: busy })))
          .children([
            d?.requiresOauth || (s.status && s.status !== "ready") ? button(t, `mcp-auth-${s.name}`, "Sign in…", (_e, cx) => this.openMcpTerminal(cx, authArgv(s.name), `Sign in to ${s.name}`), { kind: "ghost" }) : null,
            button(t, `mcp-rm-${s.name}`, "Remove…", (_e, cx) => this.removeMcp(cx, s, at), { kind: "ghost", disabled: busy }),
          ].filter(Boolean)),
        ...(!running.length ? [div().text_size(11).text_color(t.dim).child("Start a sandbox to load servers into it: sbx loads only into running sandboxes.")] : []),
      ] : []);
  }

  mcpBuild() {
    const m = this.mcpState(), i = m.inputs;
    const args = i.args.value().split(/\s+/).filter(Boolean);
    return addArgv({ name: i.name.value(), kind: m.form.kind, url: i.url.value(), command: i.command.value(), args, dir: i.dir.value() }, { existing: m.list ?? [] });
  }

  renderMcpForm(t, m) {
    const f = m.form, i = m.inputs;
    const b = this.mcpBuild();
    const touched = !!i.name.value().trim() && (f.kind === "url" ? !!i.url.value().trim() : !!i.command.value().trim());
    const kinds = [{ id: "url", label: "Remote or registry (URL)" }, { id: "command", label: "Local command" }];
    return card(t, "mcp-add", "Register a server", [
      field(t, "mcp-kind", "Kind", h_flex().gap(4).children(kinds.map((k, n) => chip(t, `mcp-kind-${k.id}`, k.label, f.kind === k.id, (_e, cx) => { f.kind = k.id; cx.notify(); }, { position: n + 1, size: kinds.length })))),
      field(t, "mcp-name", "Name", textInput(t, i.name, { a11y: "Server name", mono: true })),
      ...(f.kind === "url"
        ? [field(t, "mcp-url", "Address", textInput(t, i.url, { a11y: "Server URL or dhi.io image", mono: true }), { hint: "A remote endpoint, an MCP registry or manifest URL, or a dhi.io image. Keys and tokens don't belong in the address." })]
        : [field(t, "mcp-cmd", "Program", textInput(t, i.command, { a11y: "Program to run", mono: true })),
          field(t, "mcp-args", "Arguments", textInput(t, i.args, { a11y: "Arguments separated by spaces", mono: true }), { hint: "Separated by spaces; no commas (sbx reads --args as a list)." }),
          field(t, "mcp-dir", "Working folder", textInput(t, i.dir, { a11y: "Working folder (optional)", mono: true }))]),
      ...(touched && b.errors.length ? b.errors.map((e, n) => statusLine(t, `mcp-e${n}`, "error", e)) : []),
      ...(touched && !b.errors.length ? b.warnings.map((w, n) => statusLine(t, `mcp-w${n}`, "warning", w)) : []),
      ...(touched && !b.errors.length ? [command(t, "mcp-preview", `sbx ${b.argv.filter(a => a !== "--no-input").join(" ")}`)] : []),
      h_flex().child(button(t, "mcp-submit", f.kind === "url" ? "Open a terminal to register" : "Review and register…", (_e, cx) => this.registerMcp(cx), { kind: "primary", disabled: !touched || !!b.errors.length })),
    ], { subtitle: "Registering doesn't load the server anywhere; load it into the sandboxes that need it." });
  }

  registerMcp(cx) {
    const m = this.mcpState(), b = this.mcpBuild();
    if (b.errors.length) return;
    if (b.interactive) return this.openMcpTerminal(cx, b.argv, `Register ${m.inputs.name.value().trim()}`);
    cx.spawn(async cx => {
      const name = m.inputs.name.value().trim();
      const yes = await this.confirm({ title: `Register ${name}?`, detail: [...b.warnings, `Command: sbx ${b.argv.filter(a => a !== "--no-input").join(" ")}`].join("\n\n"), confirmLabel: "Register" });
      if (!yes) return;
      await this.mcpRun(cx, b.argv, null, name);
      if (m.list?.some(s => s.name === name)) { m.result = { ok: true, text: `Registered ${name}. Load it into the sandboxes that need it.` }; for (const k of ["name", "command", "args", "dir"]) m.inputs[k].set_value(""); }
      else if (m.result?.ok) m.result = { ok: false, text: `sbx accepted it, but ${name} isn't in sbx mcp ls yet. Reload to check.` };
      cx.notify();
    });
  }

  /** Runs one sbx mcp command, then re-reads everything so the result shown is what sbx reports. */
  async mcpRun(cx, argv, okText, name = null) {
    const m = this.mcpState();
    m.busy = name; m.result = null;
    try {
      cx.notify();
      const r = await this.sbx(argv, TIMEOUTS.info);
      m.result = r.code === 0 ? { ok: true, text: okText ?? (cleanForDisplay(r.stdout, 200) || "Done.") } : { ok: false, text: `sbx refused: ${out(r)}` };
    } catch (e) { m.result = { ok: false, text: cleanForDisplay(String(e?.message ?? e), 200) }; }
    m.busy = null;
    await this.loadMcp(cx);
  }

  openMcpTerminal(cx, argv, label) {
    const m = this.mcpState();
    run("space.new", { machine: "", name: label, argv: [this.tool("sbx"), ...argv] });
    m.result = { ok: true, level: "info", text: `${label}: finish in the terminal (sbx may open a browser), then Reload here.` };
    cx.notify();
    // The terminal opens behind the panel; close it so the terminal gets the keyboard.
    const overlay = props()?.overlay;
    if (overlay) closeOverlay(overlay);
  }

  removeMcp(cx, s, at) {
    cx.spawn(async cx => {
      const m = this.mcpState();
      const plan = removePlan(s.name, new Map([[s.name, at]]));
      const yes = await this.confirm({
        title: `Remove ${s.name}?`,
        detail: [
          "sbx removes the registration and its sign-in (OAuth) credential. Registering it again may need a new sign-in.",
          plan.unloadFrom.length ? `sbx doesn't unload it by itself, so it is unloaded first from: ${plan.unloadFrom.join(", ")}. Agents there lose its tools.` : null,
          plan.staysIn.length ? `Stopped sandboxes keep listing it until it is unloaded while they run: ${plan.staysIn.join(", ")}.` : null,
          `Commands: ${[...plan.unloadFrom.map(x => `sbx mcp unload ${s.name} --sandbox ${x}`), `sbx mcp rm --force ${s.name}`].join("; ")}`,
        ].filter(Boolean).join("\n\n"),
        confirmLabel: "Remove server", danger: true,
      });
      if (!yes) return;
      m.busy = s.name; cx.notify();
      const failed = [];
      for (const sb of plan.unloadFrom) {
        try { const r = await this.sbx(unloadArgv(s.name, sb), TIMEOUTS.info); if (r.code !== 0) failed.push(`${sb}: ${out(r)}`); }
        catch (e) { failed.push(`${sb}: ${cleanForDisplay(String(e?.message ?? e), 120)}`); }
      }
      if (failed.length) { m.busy = null; m.result = { ok: false, text: `Not removed: unloading failed (${failed.join("; ")}).` }; await this.loadMcp(cx); return; }
      await this.mcpRun(cx, removeArgv(s.name), null, s.name);
      const gone = !(m.list ?? []).some(x => x.name === s.name);
      m.result = gone ? { ok: true, text: `Removed ${s.name}.${plan.staysIn.length ? ` Still listed by stopped ${plan.staysIn.join(", ")}; unload it there after starting.` : ""}` } : m.result?.ok === false ? m.result : { ok: false, text: `sbx exited successfully but ${s.name} is still listed.` };
      cx.notify();
    });
  }
}
