// Secrets section. Mixed into the panel (see main.js); decisions live in lib/secrets.js.
//
// The panel never asks for, holds or passes a secret value. Listing shows metadata only (the
// partly masked value sbx includes is dropped by parseSecrets). Storing a secret opens a terminal
// on this computer running sbx's own command without a value: sbx asks for it without echo (or
// runs its OAuth flow), and the panel then checks `sbx secret ls` until the secret appears.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState } from "gpui-base";
import { closeOverlay, props, run } from "herdr";
import { cleanSecretOutput, customSecretArgv, describeSecret, parseSecrets, propagation, removeSecretArgv, serviceSecretArgv, servicesFromHelp } from "../lib/secrets.js";
import { TIMEOUTS } from "../lib/platform.js";
import { cleanForDisplay } from "../lib/redact.js";
import { button, card, chip, command, field, spinner, statusLine, textInput } from "../ui.js";

const WATCH_MS = 180_000, WATCH_EVERY_MS = 4_000;
// The panel closes while the person types in the terminal; the check resumes when it opens again.
let PENDING = null;
export const pendingSecret = () => (PENDING && Date.now() - PENDING.at < WATCH_MS ? PENDING : (PENDING = null));
const SOURCES = {
  custom: [{ id: "prompt", label: "Type it in a terminal" }, { id: "command", label: "Command" }, { id: "ref", label: "1Password / AWS reference" }],
  service: [{ id: "prompt", label: "Type it in a terminal" }, { id: "oauth", label: "Sign in (OAuth)" }, { id: "command", label: "Command" }, { id: "ref", label: "1Password / AWS reference" }],
};

export class SecretsView {
  secState() {
    if (!this.sec) {
      const mk = p => InputState.new({ placeholder: p });
      this.sec = {
        list: null, shadowed: [], envOnly: 0, error: null, loading: false, services: null,
        form: { kind: "custom", scope: null, service: null, source: "prompt", result: null },
        pending: pendingSecret(), // { label, match(secret) → bool, at, kind, lastCheck }
        inputs: { hosts: mk("api.example.com, *.example.org"), env: mk("EXAMPLE_API_KEY"), headers: mk("optional: X-Api-Key"), command: mk("/usr/local/bin/print-token"), ref: mk("op://vault/item/field") },
      };
      for (const i of Object.values(this.sec.inputs)) i.on("change", (_e, cx) => cx.notify());
    }
    return this.sec;
  }

  enterSecrets(cx) {
    const s = this.secState();
    cx.spawn(async cx => this.loadSecrets(cx)); // a click's or render's cx isn't valid after an await
    if (!s.services) cx.spawn(async cx => {
      try { const r = await this.sbx(["secret", "set", "--help"], TIMEOUTS.info); s.services = servicesFromHelp(r.stdout); }
      catch { s.services = []; }
      cx.notify();
    });
  }

  async loadSecrets(cx) {
    const s = this.secState();
    if (s.loading || this.caps.secrets?.available === false) return;
    s.loading = true;
    try {
      const r = await this.sbx(["--no-input", "secret", "ls", "--json"], TIMEOUTS.list);
      if (r.code !== 0) s.error = cleanSecretOutput(cleanForDisplay(r.stderr || r.stdout, 300)) || `sbx secret ls exited ${r.code}`;
      else { const d = parseSecrets(r.stdout); s.list = d.secrets; s.shadowed = d.shadowed; s.envOnly = d.envOnly; s.error = null; }
    } catch (e) { s.error = cleanForDisplay(String(e?.message ?? e), 200); }
    finally { s.loading = false; }
    if (s.pending && s.list?.some(s.pending.match)) {
      s.form.result = { ok: true, text: `${s.pending.label} is stored (listed by sbx secret ls). ${propagation(s.pending.kind)}` };
      s.pending = PENDING = null;
    }
    cx.notify();
  }

  /** 1-second tick from main.js: after a terminal was opened to store a secret, look for it for a while. */
  secretsTick(cx) {
    const s = this.sec;
    if (!s?.pending || this.section !== "secrets") return;
    if (Date.now() - s.pending.at > WATCH_MS) {
      s.form.result = { ok: false, text: `${s.pending.label} isn't listed yet. If you finished in the terminal, press Reload; if sbx reported an error there, nothing was stored.` };
      s.pending = PENDING = null; cx.notify(); return;
    }
    if (Date.now() - (s.pending.lastCheck ?? 0) >= WATCH_EVERY_MS) { s.pending.lastCheck = Date.now(); this.loadSecrets(cx); }
  }

  buildSecret() {
    const s = this.secState(), f = s.form, i = s.inputs;
    const split = v => v.split(/[,\s]+/).map(x => x.trim()).filter(Boolean);
    const validSandbox = n => (this.sandboxes ?? []).some(x => x.name === n);
    const scope = f.scope ? "sandbox" : "global";
    if (f.kind === "custom") {
      const b = customSecretArgv({ scope, sandbox: f.scope, hosts: split(i.hosts.value()), env: i.env.value(), headers: split(i.headers.value()), source: f.source, command: i.command.value(), ref: i.ref.value() }, { validSandbox });
      const hosts = split(i.hosts.value()), env = i.env.value().trim();
      return { ...b, kind: "custom", label: env ? `${env} → ${hosts.join(", ")}` : hosts.join(", "),
        match: x => x.kind === "custom" && hosts.every(h => x.hosts.includes(h)) && (!env || x.env === env) && (scope === "global" ? x.scope === "global" : x.sandbox === f.scope) };
    }
    const b = serviceSecretArgv({ service: f.service, scope, sandbox: f.scope, mode: f.source, command: i.command.value(), ref: i.ref.value() }, { services: s.services ?? [], validSandbox });
    return { ...b, warnings: f.source === "command" ? ["sbx runs this command on this computer, with your permissions, whenever it refreshes the secret. Use an absolute path outside any folder a sandbox mounts."] : [],
      kind: "service", label: `${f.service ?? "service"} secret`,
      match: x => x.kind === "service" && x.service === f.service && (scope === "global" ? x.scope === "global" : x.sandbox === f.scope) };
  }

  renderSecrets(t, _rows, _stale, cx) {
    const s = this.secState();
    if (!s.list && !s.loading && !s.error) this.enterSecrets(cx);
    const body = v_flex().id("secrets").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(10).gap(8);
    if (this.caps.secrets?.available === false) return body.child(statusLine(t, "sec-na", "warning", this.caps.secrets.reason));
    body.child(div().text_size(11).text_color(t.dim).child("Docker keeps secrets on this computer and puts them into requests at its proxy: sandboxes see a placeholder, never the value. This panel shows names, hosts and placeholders only, and never asks for a value: sbx asks for it in a terminal, without showing what you type."));
    body.child(this.renderSecretForm(t, s));

    body.child(h_flex().gap(8).items_center().pt(6)
      .child(div().font_semibold().text_size(13).child("Stored secrets"))
      .child(div().flex_1())
      .child(button(t, "sec-reload", "Reload", (_e, cx) => cx.spawn(async cx => this.loadSecrets(cx)), { kind: "ghost" })));
    if (s.error) body.child(statusLine(t, "sec-err", "error", `sbx secret ls failed: ${s.error}`));
    if (!s.list) return body.child(h_flex().gap(6).items_center().text_color(t.muted).child(spinner(t)).child("Loading secrets…"));
    if (!s.list.length) body.child(div().text_size(12).text_color(t.muted).child("No secrets stored in sbx."));
    const groups = [["Global (every sandbox)", s.list.filter(x => x.scope !== "sandbox")]];
    for (const name of [...new Set(s.list.filter(x => x.scope === "sandbox").map(x => x.sandbox))].sort()) {
      const known = (this.sandboxes ?? []).some(x => x.name === name);
      groups.push([`Only ${name}${known ? "" : " (no such sandbox now)"}`, s.list.filter(x => x.scope === "sandbox" && x.sandbox === name)]);
    }
    for (const [label, list] of groups) {
      if (!list.length) continue;
      body.child(div().pt(4).text_size(12).text_color(t.muted).font_semibold().child(`${label} (${list.length})`));
      body.children(list.map((x, k) => this.renderSecretRow(t, x, `${label}-${k}`)));
    }
    if (s.shadowed.length) body.child(statusLine(t, "sec-shadow", "info", `Overridden by a sandbox's own secret in at least one sandbox: ${s.shadowed.join(", ")}.`));
    if (s.envOnly) body.child(statusLine(t, "sec-envonly", "info", `sbx reports ${s.envOnly} credential${s.envOnly === 1 ? "" : "s"} that only exist${s.envOnly === 1 ? "s" : ""} as environment variables of the sbx daemon. The panel doesn't read them.`));
    return body;
  }

  renderSecretForm(t, s) {
    const f = s.form, i = s.inputs;
    if (f.kind === "custom" && this.caps.customSecrets?.available === false) f.kind = "service";
    const b = this.buildSecret();
    const touched = f.kind === "custom" ? !!i.hosts.value().trim() : !!f.service;
    const kinds = [{ id: "custom", label: "Any API (custom)" }, { id: "service", label: "Agent or service" }].filter(k => k.id !== "custom" || this.caps.customSecrets?.available !== false);
    const sources = SOURCES[f.kind];
    if (!sources.some(x => x.id === f.source)) f.source = "prompt";
    return card(t, "sec-add", "Store a secret", [
      field(t, "sec-kind", "Kind", h_flex().gap(4).children(kinds.map((k, n) => chip(t, `sec-kind-${k.id}`, k.label, f.kind === k.id, (_e, cx) => { f.kind = k.id; f.result = null; cx.notify(); }, { position: n + 1, size: kinds.length })))),
      ...(f.kind === "service" ? [field(t, "sec-svc", "Service", s.services === null ? h_flex().gap(6).child(spinner(t)).child("Reading sbx's services…")
        : h_flex().gap(4).flex_wrap().children(s.services.map((x, n) => chip(t, `sec-svc-${x}`, x, f.service === x, (_e, cx) => { f.service = x; cx.notify(); }, { position: n + 1, size: s.services.length }))),
        { hint: "The services this sbx lists in sbx secret set --help." })]
        : [field(t, "sec-hosts", "Target hosts", textInput(t, i.hosts, { a11y: "Hosts that receive the secret, separated by commas" }), { hint: "Docker's proxy puts the secret only into requests to these hosts." }),
          field(t, "sec-env", "Variable", textInput(t, i.env, { a11y: "Environment variable name for the placeholder", mono: true }), { hint: "Set to the placeholder in sandboxes created afterwards." }),
          field(t, "sec-headers", "Headers", textInput(t, i.headers, { a11y: "Request headers, separated by commas (optional)", mono: true }), { hint: "Empty: sbx's default headers (Authorization, X-Api-Key and others)." })]),
      field(t, "sec-scope", "Applies to", this.sandboxChips(t, "sec-sb", f.scope, (id, cx) => { f.scope = id; cx.notify(); }, { allLabel: "Every sandbox (global)" })),
      field(t, "sec-src", "Value from", h_flex().gap(4).flex_wrap().children(sources.map((x, n) => chip(t, `sec-src-${x.id}`, x.label, f.source === x.id, (_e, cx) => { f.source = x.id; cx.notify(); }, { position: n + 1, size: sources.length })))),
      ...(f.source === "command" ? [field(t, "sec-cmd", "Command", textInput(t, i.command, { a11y: "Command that prints the secret", mono: true }), { hint: "Runs on this computer; its output is the value." })] : []),
      ...(f.source === "ref" ? [field(t, "sec-ref", "Reference", textInput(t, i.ref, { a11y: "1Password op:// reference or AWS Secrets Manager ARN", mono: true }), { hint: "The op or aws CLI must be installed and signed in." })] : []),
      ...(touched && b.errors.length ? b.errors.map((e, n) => statusLine(t, `sec-e${n}`, "error", e)) : []),
      ...(touched && !b.errors.length ? (b.warnings ?? []).map((w, n) => statusLine(t, `sec-w${n}`, "warning", w)) : []),
      ...(touched && !b.errors.length ? [command(t, "sec-preview", `sbx ${b.argv.join(" ")}`)] : []),
      ...(f.result ? [statusLine(t, "sec-result", f.result.ok ? "success" : f.result.level ?? "error", f.result.text)] : []),
      h_flex().gap(8).items_center()
        .child(button(t, "sec-open", f.source === "oauth" ? "Open a terminal to sign in" : f.source === "prompt" ? "Open a terminal to enter it" : "Open a terminal to store it",
          (_e, cx) => this.openSecretTerminal(cx), { kind: "primary", disabled: !touched || !!b.errors.length }))
        .children([s.pending ? h_flex().gap(6).items_center().text_size(11).text_color(t.muted).child(spinner(t)).child(`Waiting for ${s.pending.label} to appear…`) : null].filter(Boolean)),
    ], { subtitle: "The terminal runs sbx on this computer; the value never passes through Herdr or this panel." });
  }

  renderSecretRow(t, x, key) {
    const id = key.replace(/[^A-Za-z0-9_-]/g, "_");
    return v_flex().id(`sec-${id}`).gap(2).py(4).border_b_1().border_color(t.border).text_size(12)
      .child(h_flex().gap(8).items_center()
        .child((x.kind === "custom" ? div().font_family("monospace") : div()).flex_1().min_w(0).truncate().child(x.label || "(unnamed)"))
        .child(button(t, `sec-rm-${id}`, "Remove…", (_e, cx) => this.removeSecret(cx, x), { kind: "ghost", a11y: `Remove secret ${x.label}` })))
      .child(div().text_size(11).text_color(t.dim).child(describeSecret(x)))
      .children([x.placeholder ? div().text_size(11).text_color(t.dim).child(`Placeholder (what the sandbox sees, not the secret): ${x.placeholder}`) : null].filter(Boolean));
  }

  openSecretTerminal(cx) {
    const s = this.secState(), f = s.form;
    const b = this.buildSecret();
    if (b.errors.length || !b.argv) { f.result = { ok: false, text: b.errors.join(" ") }; cx.notify(); return; }
    cx.spawn(async cx => {
      if (b.warnings?.length && f.source === "command") {
        const yes = await this.confirm({ title: "Store a command as the secret's source?", detail: [...b.warnings, `Command: sbx ${b.argv.join(" ")}`].join("\n\n"), confirmLabel: "Open terminal" });
        if (!yes) return;
      }
      // A terminal on this computer (machine ""), where sbx asks for the value itself.
      run("space.new", { machine: "", name: `Store ${b.label}`, argv: [this.tool("sbx"), ...b.argv] });
      s.pending = PENDING = { label: b.label, match: b.match, kind: b.kind, at: Date.now(), lastCheck: Date.now() };
      f.result = { ok: true, level: "info", text: f.source === "oauth" ? "Finish the sign-in in the terminal (it opens a browser). The panel checks sbx for the new secret." : f.source === "prompt" ? "Type the value in the terminal (the panel closes so it gets the keyboard): sbx doesn't show it. If a secret already exists there, sbx asks before replacing it. The panel checks sbx for the new secret." : "Finish in the terminal: sbx checks the source before storing it. The panel checks sbx for the new secret." };
      cx.notify();
      // The terminal opens behind the panel: close it so sbx's prompt gets the keyboard.
      const overlay = props()?.overlay;
      if (overlay) closeOverlay(overlay);
    });
  }

  removeSecret(cx, x) {
    cx.spawn(async cx => {
      const s = this.secState();
      let argv;
      try { argv = removeSecretArgv(x); } catch (e) { s.form.result = { ok: false, text: `Can't remove this one from the panel: ${e.message}. Use sbx secret rm in a terminal.` }; cx.notify(); return; }
      const users = x.scope === "sandbox" ? x.sandbox : "every sandbox";
      const yes = await this.confirm({
        title: `Remove ${x.label}?`,
        detail: [describeSecret(x), `Requests from ${users} that relied on it will fail to authenticate${x.kind === "custom" ? ` (Docker's proxy no longer replaces the placeholder ${x.placeholder})` : ""}. There's no undo: storing it again needs the value.`,
          `Command: sbx ${argv.filter(a => a !== "--no-input").join(" ")}`].join("\n\n"),
        confirmLabel: "Remove secret", danger: true,
      });
      if (!yes) return;
      try {
        const r = await this.sbx(argv, TIMEOUTS.info);
        const out = cleanSecretOutput(cleanForDisplay(r.code === 0 ? r.stdout : r.stderr || r.stdout, 400)); // sbx prints the partly masked value; dropped
        await this.loadSecrets(cx);
        const still = (s.list ?? []).some(y => y.kind === x.kind && y.label === x.label && y.scope === x.scope && y.sandbox === x.sandbox);
        s.form.result = r.code === 0 && !still ? { ok: true, text: `Removed ${x.label}.` } : { ok: false, text: r.code !== 0 ? `sbx refused: ${out}` : "sbx exited successfully but the secret is still listed." };
      } catch (e) { s.form.result = { ok: false, text: cleanForDisplay(String(e?.message ?? e), 200) }; }
      cx.notify();
    });
  }
}
