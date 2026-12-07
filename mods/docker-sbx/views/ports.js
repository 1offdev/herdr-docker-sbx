// Ports section: every sandbox's published ports, publish, remove, copy and open.
// Mixed into the panel (see main.js); decisions live in lib/ports.js.
//
// Open uses Herdr's own URL opener (cx.open_url: http/https only, the system's browser). The
// separate herdr-local-browser mod isn't needed or called; if you use it, localhost links clicked
// in a terminal open there as usual.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState } from "gpui-base";
import { buildPublish, describeMapping, isLoopback, localUrl, parsePorts, parsePublish, unpublishArgv } from "../lib/ports.js";
import { TIMEOUTS } from "../lib/platform.js";
import { cleanForDisplay } from "../lib/redact.js";
import { button, card, chip, field, spinner, statusLine, textInput } from "../ui.js";

const PROTO_CHOICES = [["", "Default (TCP, IPv4)"], ["tcp", "TCP (IPv4 and IPv6)"], ["udp", "UDP"]];

export class PortsView {
  portState() {
    if (!this.pt) {
      const mk = p => { const s = InputState.new({ placeholder: p }); s.on("change", (_e, cx) => cx.notify()); return s; };
      this.pt = {
        mappings: null, errors: {}, loading: false, filter: null, result: null, busy: false,
        form: { sandbox: null, protocol: "" }, inputs: { sandboxPort: mk("3000"), hostPort: mk("automatic"), hostIp: mk("this computer only (127.0.0.1)") },
      };
    }
    return this.pt;
  }

  enterPorts(cx) { cx.spawn(async cx => this.loadPorts(cx)); }

  async loadPorts(cx) {
    const p = this.portState();
    if (p.loading) return;
    p.loading = true; cx.notify();
    const names = (this.sandboxes ?? []).map(s => s.name);
    const all = [], errors = {};
    // port ls never starts a stopped sandbox (verified with sbx 0.55); one sandbox at a time.
    for (const name of names) {
      try {
        const r = await this.sbx(["--no-input", "port", "ls", name, "--json"], TIMEOUTS.list);
        if (r.code === 0) all.push(...parsePorts(r.stdout, name));
        else errors[name] = cleanForDisplay(r.stderr || r.stdout, 200);
      } catch (e) { errors[name] = cleanForDisplay(String(e?.message ?? e), 200); }
    }
    p.mappings = all; p.errors = errors; p.loading = false;
    cx.notify();
  }

  renderPorts(t, _rows, _stale, cx) {
    const p = this.portState();
    if (p.mappings === null && !p.loading) this.enterPorts(cx);
    const body = v_flex().id("ports").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(10).gap(8);
    body.child(div().text_size(11).text_color(t.dim).child("Published ports forward a port on this computer to a port inside a sandbox (sbx port). They're kept while a sandbox is stopped (shown inactive) and come back when it starts. By default they're bound to 127.0.0.1: only this computer can reach them. Mappings made elsewhere (sbx run --publish, the TUI) are listed and left alone."));
    body.child(this.renderPublishForm(t, p));
    if (p.result) body.child(statusLine(t, "pt-res", p.result.ok ? "success" : p.result.level === "warning" ? "warning" : "error", p.result.text));
    const names = (this.sandboxes ?? []).map(s => s.name);
    body.child(h_flex().gap(6).items_center().pt(4)
      .child(div().font_semibold().text_size(13).child("Published"))
      .child(div().text_size(12).text_color(t.dim).child(p.mappings ? `${p.mappings.length} mapping${p.mappings.length === 1 ? "" : "s"}` : ""))
      .child(div().flex_1())
      .children([p.loading ? spinner(t) : null].filter(Boolean))
      .child(button(t, "pt-refresh", "Refresh", (_e, cx) => cx.spawn(async cx => this.loadPorts(cx)), { kind: "ghost" })));
    const items = [{ id: null, label: "All sandboxes" }, ...names.map(n => ({ id: n, label: n }))];
    body.child(h_flex().gap(4).flex_wrap().children(items.map((it, i) => chip(t, `pt-f-${it.id ?? "all"}`, it.label, p.filter === it.id, (_e, cx) => { p.filter = it.id; cx.notify(); }, { position: i + 1, size: items.length }))));
    for (const [name, e] of Object.entries(p.errors)) body.child(statusLine(t, `pt-err-${name}`, "error", `sbx port ls ${name}: ${e}`));
    if (!p.mappings) return body.child(h_flex().gap(6).text_color(t.muted).child(spinner(t)).child("Reading published ports…"));
    const shown = p.mappings.filter(m => !p.filter || m.sandbox === p.filter);
    if (!shown.length) return body.child(div().py(12).text_size(12).text_color(t.muted).child("No published ports."));
    return body.children(shown.map(m => this.renderMapping(t, m)));
  }

  renderMapping(t, m) {
    const key = `${m.sandbox}-${m.hostIp ?? "lo"}-${m.hostPort ?? "auto"}-${m.sandboxPort}-${m.protocol}`.replace(/[^A-Za-z0-9_-]/g, "_");
    const url = localUrl(m), https = localUrl(m, "https");
    return h_flex().id(`pt-${key}`).gap(8).items_center().py(4).border_b_1().border_color(t.border).text_size(12)
      .child(div().w(8).h(8).rounded(4).flex_none().bg(m.inactive ? t.dim : !isLoopback(m.hostIp) ? t.working : t.ansi2))
      .child(v_flex().flex_1().min_w(0)
        .child(div().font_family("monospace").truncate().child(describeMapping(m)))
        .children([url && !m.inactive ? div().text_size(11).text_color(t.dim).child(url) : null].filter(Boolean)))
      .children([url ? button(t, `pt-copy-${key}`, "Copy URL", (_e, cx) => { cx.write_to_clipboard(url); this.pt.result = { ok: true, text: `Copied ${url}` }; cx.notify(); }, { kind: "ghost", a11y: `Copy ${url}` }) : null].filter(Boolean))
      .children([url && !m.inactive ? button(t, `pt-open-${key}`, "Open", (_e, cx) => cx.open_url(url), { kind: "ghost", tooltip: `${url} in your browser`, a11y: `Open ${url}` }) : null].filter(Boolean))
      .children([https && !m.inactive ? button(t, `pt-open-s-${key}`, "HTTPS", (_e, cx) => cx.open_url(https), { kind: "ghost", tooltip: `${https} (if the service speaks TLS)` }) : null].filter(Boolean))
      .child(button(t, `pt-rm-${key}`, "Remove…", (_e, cx) => this.unpublish(cx, m), { kind: "ghost", a11y: `Remove the mapping ${describeMapping(m)}` }));
  }

  renderPublishForm(t, p) {
    const f = p.form, i = p.inputs;
    const running = (this.sandboxes ?? []).filter(s => s.status === "running").map(s => s.name);
    const b = buildPublish({ sandbox: f.sandbox, sandboxPort: i.sandboxPort.value(), hostPort: i.hostPort.value(), hostIp: i.hostIp.value(), protocol: f.protocol }, p.mappings ?? []);
    const typed = i.sandboxPort.value().trim();
    return card(t, "pt-form", "Publish a port", [
      field(t, "pt-sb", "Sandbox", running.length ? h_flex().gap(4).flex_wrap().children(running.map((n, k) => chip(t, `pt-sb-${n}`, n, f.sandbox === n, (_e, cx) => { f.sandbox = n; cx.notify(); }, { position: k + 1, size: running.length })))
        : div().text_size(12).text_color(t.muted).child("No sandbox is running."), { hint: "Running sandboxes only: sbx would start a stopped one to publish." }),
      field(t, "pt-sp", "Sandbox port", textInput(t, i.sandboxPort, { width: 90, a11y: "Port inside the sandbox" }), { hint: "Where the service listens inside the sandbox." }),
      field(t, "pt-hp", "Host port", textInput(t, i.hostPort, { width: 110, a11y: "Port on this computer, empty for automatic" }), { hint: "Empty: sbx picks a free port (it can change after a restart)." }),
      field(t, "pt-ip", "Bind address", textInput(t, i.hostIp, { width: 240, a11y: "Address on this computer" }), { hint: "Empty keeps it on this computer. 0.0.0.0 would expose it to your networks." }),
      field(t, "pt-pr", "Protocol", h_flex().gap(4).flex_wrap().children(PROTO_CHOICES.map(([v, l], k) => chip(t, `pt-pr-${v || "def"}`, l, f.protocol === v, (_e, cx) => { f.protocol = v; cx.notify(); }, { position: k + 1, size: PROTO_CHOICES.length })))),
      ...(typed && b.errors.length ? b.errors.map((e, k) => statusLine(t, `pt-e${k}`, "error", e)) : []),
      ...(typed ? b.warnings.map((w, k) => statusLine(t, `pt-w${k}`, w.external ? "warning" : "info", w.text)) : []),
      h_flex().gap(8).items_center()
        .child(button(t, "pt-publish", p.busy ? "Publishing…" : "Review and publish…", (_e, cx) => this.publish(cx), { kind: "primary", disabled: p.busy || !b.argv }))
        .children([p.busy ? spinner(t) : null].filter(Boolean))
        .children([b.argv ? div().text_size(11).text_color(t.dim).font_family("monospace").child(`sbx port publish ${f.sandbox} ${b.spec}`) : null].filter(Boolean)),
    ]);
  }

  publish(cx) {
    const p = this.portState(), f = p.form, i = p.inputs;
    const b = buildPublish({ sandbox: f.sandbox, sandboxPort: i.sandboxPort.value(), hostPort: i.hostPort.value(), hostIp: i.hostIp.value(), protocol: f.protocol }, p.mappings ?? [], { validSandbox: s => (this.sandboxes ?? []).some(x => x.name === s && x.status === "running") });
    if (!b.argv) { p.result = { ok: false, text: b.errors.join(" ") || "Choose a running sandbox." }; cx.notify(); return; }
    cx.spawn(async cx => {
      const yes = await this.confirm({
        title: b.external ? `Expose ${f.sandbox}:${i.sandboxPort.value().trim()} to other computers?` : `Publish ${f.sandbox}:${i.sandboxPort.value().trim()}?`,
        detail: [
          b.external ? `${b.warnings.find(w => w.external).text} Anything listening on that port inside the sandbox answers them, without Herdr or Docker asking. Only continue if that service is meant to be shared and is protected.` : "Only this computer can reach it (loopback).",
          "Your service must be running inside the sandbox for the port to answer. The mapping stays until you remove it, including across stop and start.",
          `Command: sbx port publish ${f.sandbox} ${b.spec}`,
        ].join("\n\n"),
        confirmLabel: b.external ? "Expose to the network" : "Publish", danger: b.external,
      });
      if (!yes) return;
      p.busy = true; p.result = null; cx.notify();
      try {
        const r = await this.sbx(b.argv, TIMEOUTS.info);
        const out = parsePublish(r.stdout, r.stderr, f.sandbox);
        await this.loadPorts(cx);
        if (!out.ok) p.result = { ok: false, text: `sbx didn't publish it: ${cleanForDisplay(out.error || r.stderr || r.stdout || `exit ${r.code}`, 300)}` };
        else {
          const m = out.published[0];
          const listed = (p.mappings ?? []).some(x => x.sandbox === f.sandbox && x.sandboxPort === m.sandboxPort && x.hostPort === m.hostPort);
          p.result = listed ? { ok: true, text: `Published: ${describeMapping(m)}.${localUrl(m) ? ` ${localUrl(m)}` : ""}` } : { ok: false, level: "warning", text: "sbx answered, but the mapping isn't listed yet. Refresh to check." };
          if (listed) { i.sandboxPort.set_value(""); i.hostPort.set_value(""); }
        }
      } catch (e) { p.result = { ok: false, text: cleanForDisplay(String(e?.message ?? e), 200) }; }
      p.busy = false; cx.notify();
    });
  }

  unpublish(cx, m) {
    const p = this.portState();
    let argv;
    try { argv = unpublishArgv(m); } catch { p.result = { ok: false, text: "That mapping can't be removed from the panel." }; cx.notify(); return; }
    cx.spawn(async cx => {
      const yes = await this.confirm({
        title: `Remove ${m.hostPort ? `${m.hostPort} → ` : ""}${m.sandbox}:${m.sandboxPort}?`,
        detail: `${describeMapping(m)}\n\nThis computer stops forwarding to it. Nothing inside the sandbox changes; publish it again at any time.\n\nCommand: sbx ${argv.filter(a => a !== "--no-input").join(" ")}`,
        confirmLabel: "Remove mapping",
      });
      if (!yes) return;
      try {
        const r = await this.sbx(argv, TIMEOUTS.info);
        await this.loadPorts(cx);
        const still = (p.mappings ?? []).some(x => x.sandbox === m.sandbox && x.sandboxPort === m.sandboxPort && x.hostPort === m.hostPort && x.protocol === m.protocol);
        p.result = r.code !== 0 ? { ok: false, text: `sbx refused: ${cleanForDisplay(r.stderr || r.stdout, 300)}` } : still ? { ok: false, text: "sbx answered, but the mapping is still listed." } : { ok: true, text: `Removed ${describeMapping(m)}.` };
      } catch (e) { p.result = { ok: false, text: cleanForDisplay(String(e?.message ?? e), 200) }; }
      cx.notify();
    });
  }
}
