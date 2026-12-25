// New sandbox and Duplicate form (mixed into the panel; see main.js).
// Decisions live in lib/create.js and lib/paths.js; this file draws the form and runs the steps.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState } from "gpui-base";
import { appHome, exec, home, pickFolder, writeTextFile, readTextFile } from "herdr";
import { agentsFromSettings, createSummary, planDuplicate, parseInspect, snapshotTag, SKILLS_MODES, validateCreate } from "../lib/create.js";
import { checkAll, checkPath, containedCandidates, HELPER_PS1, mkdirArgv, parseResolve, resolveArgv, suggestWorkspace, worst } from "../lib/paths.js";
import { parsePolicy } from "../lib/policy.js";
import { parseSecrets } from "../lib/secrets.js";
import { validSandboxName } from "../lib/sbx.js";
import { credentialAdvice } from "../lib/credentials.js";
import { CheckBook, currentErrors, sameRequest, samePath, wsEdited, wsInitial, wsNameChanged, wsUseDefault } from "../lib/wsform.js";
import { TIMEOUTS } from "../lib/platform.js";
import { cleanForDisplay, safeText } from "../lib/redact.js";
import * as lifecycle from "../lib/lifecycle.js";
import { button, card, checkbox, chip, field, spinner, statusLine, textInput } from "../ui.js";

const list = s => String(s ?? "").split(/[\s,]+/).map(x => x.trim()).filter(Boolean);

export class CreateView {
  // ---- opening ----------------------------------------------------------------------------

  newInputs(values = {}) {
    const mk = (k, placeholder) => { const s = InputState.new({ placeholder, value: values[k] ?? "" }); s.on("change", (_e, cx) => { if (this.form) { this.form.dirty = true; this.formInputChanged(k); } cx.notify(); }); return s; };
    return {
      name: mk("name", "my-project"), workspace: mk("workspace", "Folder on this computer"), cpus: mk("cpus", "auto"), memory: mk("memory", "default"), rootSize: mk("rootSize", "default"), dockerSize: mk("dockerSize", "default"),
      kits: mk("kits", "none"), template: mk("template", "agent's default image"), deny: mk("deny", "none"), publish: mk("publish", "none"), staticMcp: mk("staticMcp", "server names, or none"),
    };
  }

  /** Keep the workspace field, its checks and its errors consistent with what is typed. */
  formInputChanged(k) {
    const f = this.form;
    if (!f || f.syncing) return;
    if (k === "workspace") wsEdited(f.ws, f.inputs.workspace.value());
    if (k === "name") {
      const next = wsNameChanged(f.ws, f.inputs.workspace.value(), this.defaultSuggestion());
      if (next != null) { f.syncing = true; try { f.inputs.workspace.set_value(next); } finally { f.syncing = false; } }
    }
    f.errors = currentErrors(f.errors, this.formPaths(), this.hostPlatform());
  }

  /** Every host path the form shows now (expanded), main workspace first. */
  formPaths() {
    const f = this.form;
    if (!f) return [];
    return [f.inputs.workspace.value().trim(), ...f.extra.map(m => m.host.value().trim())].filter(Boolean).map(p => this.expand(p));
  }

  defaultSuggestion() {
    const d = this.settings.defaultWorkspace, n = this.form?.inputs.name.value().trim();
    return d && n ? suggestWorkspace(d, n, { platform: this.hostPlatform(), home: home() }) : null;
  }

  /** Check one path; the result is kept only if no newer check of the same path started meanwhile. */
  async checkFolder(path) {
    const f = this.form;
    const ticket = f.book.begin(path);
    const c = await this.checkHostPath(path);
    if (this.form === f) f.book.accept(path, ticket, c);
    return c;
  }

  releaseForm() {
    if (!this.form) return;
    for (const s of Object.values(this.form.inputs)) s.release?.();
    for (const m of this.form.extra) { m.host.release?.(); m.target.release?.(); }
    this.form = null;
  }

  openCreate(cx) {
    this.releaseForm();
    this.form = { mode: "create", inputs: this.newInputs(), agent: null, skills: "default", clone: false, readOnly: false, mcpMode: "dynamic", extra: [], book: new CheckBook(this.hostPlatform()), ws: wsInitial(), acknowledged: new Set(), errors: [], warnings: [], busy: null, plan: null, snapshot: false };
    this.section = "sandboxes";
    this.loadAgents(cx);
    this.loadHostGit(cx);
    cx.notify();
  }

  async loadAgents(cx) {
    if (this.agentList) return;
    try {
      const r = await this.sbx(["--no-input", "settings", "ls", "--json"], TIMEOUTS.info);
      this.agentList = agentsFromSettings(r.code === 0 ? r.stdout : null);
    } catch { this.agentList = agentsFromSettings(null); }
    cx.notify();
  }

  /** Duplicate: read the source's configuration, then open the form with the preview. */
  openDuplicate(cx, row) {
    this.releaseForm();
    this.form = { mode: "duplicate", source: row.name, loading: true, inputs: this.newInputs(), agent: null, skills: "default", clone: false, readOnly: false, mcpMode: "dynamic", extra: [], book: new CheckBook(this.hostPlatform()), ws: wsInitial(), acknowledged: new Set(), errors: [], warnings: [], busy: null, plan: null, snapshot: false };
    this.section = "sandboxes";
    this.loadAgents(cx);
    this.loadHostGit(cx);
    cx.spawn(async cx => {
      const f = this.form;
      const json = async argv => { try { const r = await this.sbx(argv, TIMEOUTS.info); return r.code === 0 ? r.stdout : null; } catch { return null; } };
      const [ins, pol, sec, ports] = await Promise.all([
        json(["--no-input", "inspect", row.name, "--json"]), json(["--no-input", "policy", "ls", row.name, "--json"]),
        json(["--no-input", "secret", "ls", "--sandbox", row.name, "--json"]), json(["--no-input", "port", "ls", row.name, "--json"]),
      ]);
      if (this.form !== f) return;
      let src;
      try { src = parseInspect(ins); } catch { f.loading = false; f.errors = [{ field: "source", text: `Couldn't read ${row.name}'s configuration (sbx inspect).` }]; cx.notify(); return; }
      let rules = [], secrets = [], portList = [];
      // Global rules plus this sandbox's own, matched by name (never another sandbox's rules).
      const ownOrGlobal = x => x.scope !== "sandbox" || x.sandbox === row.name || x.appliesTo === row.name;
      try { rules = parsePolicy(pol).rules.filter(x => x.network && ownOrGlobal(x)); } catch { /* shown as not copied */ }
      try { secrets = parseSecrets(sec).secrets.filter(ownOrGlobal); } catch { /* none */ }
      try { const p = JSON.parse(ports ?? "[]"); portList = (Array.isArray(p) ? p : p?.ports ?? []).map(x => (typeof x === "string" ? x : `${x.host_port ?? x.hostPort ?? "?"}:${x.sandbox_port ?? x.port ?? "?"}`)); } catch { /* none */ }
      const taken = new Set((this.sandboxes ?? []).map(s => s.name.toLowerCase()));
      let name = `${row.name}-copy`.slice(0, 63);
      for (let i = 2; taken.has(name.toLowerCase()) && i < 100; i++) name = `${row.name}-copy${i}`.slice(0, 63);
      f.src = src; f.rules = rules; f.secrets = secrets; f.ports = portList;
      const plan = planDuplicate(src, { name, rules, secrets, ports: portList });
      const o = plan.options;
      for (const s of Object.values(f.inputs)) s.release?.();
      f.inputs = this.newInputs({ name, workspace: o.workspaces[0]?.host ?? "", cpus: o.cpus ?? "", memory: o.memory ?? "", kits: o.kits.join(", "), deny: o.denyNetwork.join(", "), staticMcp: o.staticMcp ? o.staticMcp.join(", ") : "" });
      f.agent = o.agent; f.readOnly = !!o.workspaces[0]?.readOnly; f.mcpMode = o.staticMcp ? "static" : "dynamic";
      f.extra = o.workspaces.slice(1).map(w => this.newMount(w));
      f.plan = plan; f.loading = false;
      cx.notify();
    });
    cx.notify();
  }

  newMount(w = {}) {
    const host = InputState.new({ placeholder: "Folder on this computer", value: w.host ?? "" });
    const target = InputState.new({ placeholder: "same path inside the sandbox", value: w.target ?? "" });
    return { host, target, readOnly: w.readOnly ?? true };
  }

  // ---- reading the form -------------------------------------------------------------------

  formRequest() {
    const f = this.form, i = f.inputs;
    const ws = [];
    const main = i.workspace.value().trim();
    if (main) ws.push({ host: main, target: null, readOnly: f.readOnly });
    for (const m of f.extra) if (m.host.value().trim()) ws.push({ host: m.host.value().trim(), target: m.target.value().trim() || null, readOnly: m.readOnly });
    const mcpNames = list(i.staticMcp.value()).filter(n => n !== "none");
    return {
      name: i.name.value().trim(), agent: f.agent ?? "", workspaces: ws.map(w => ({ ...w, host: this.expand(w.host) })),
      kits: list(i.kits.value()), cpus: i.cpus.value().trim(), memory: i.memory.value().trim(), rootSize: i.rootSize.value().trim(), dockerSize: i.dockerSize.value().trim(), template: i.template.value().trim() || null,
      skills: f.skills, clone: f.clone, staticMcp: f.mcpMode === "static" ? mcpNames : null, denyNetwork: list(i.deny.value()), publish: list(i.publish.value()),
    };
  }

  expand(p) {
    const h = home();
    return p === "~" ? h : /^~[\\/]/.test(p) ? h.replace(/[\\/]+$/, "") + p.slice(1) : p;
  }

  guardOpts() { return { platform: this.hostPlatform(), home: home(), guard: this.settings.guard }; }

  async helperPs1() {
    const path = appHome().replace(/[\\/]+$/, "") + "/data/docker-sbx/hds-helper.ps1";
    const cur = await readTextFile(path).catch(() => null);
    if (cur !== HELPER_PS1) await writeTextFile(path, HELPER_PS1, cur);
    return path;
  }

  /** Resolve symlinks/junctions and check one host path against the workspace guard. */
  async checkHostPath(input) {
    const platform = this.hostPlatform();
    const ps1Path = platform === "win32" ? await this.helperPs1() : null;
    let res = null;
    try {
      const a = resolveArgv(input, [], { platform, ps1Path });
      const r = await exec(a.command, a.args, { timeout: TIMEOUTS.list });
      res = parseResolve(r.stdout);
      const cands = res.resolved ? containedCandidates(res.resolved, this.guardOpts()) : [];
      if (cands.length) {
        const b = resolveArgv(input, cands, { platform, ps1Path });
        res.has = parseResolve((await exec(b.command, b.args, { timeout: TIMEOUTS.list })).stdout).has;
      }
    } catch (e) { res = { complete: false, error: cleanForDisplay(String(e?.message ?? e), 160) }; }
    const findings = checkPath(input, { ...this.guardOpts(), resolved: res?.resolved ?? null, existing: res?.complete ? res.has : null });
    return { input, res, findings, at: Date.now() };
  }

  async checkFormPaths(cx) {
    const req = this.formRequest();
    const f = this.form;
    const checks = {};
    for (const w of req.workspaces) checks[w.host] = await this.checkFolder(w.host);
    cx.notify();
    return { req, checks };
  }

  // ---- submitting -------------------------------------------------------------------------

  submitForm(cx) {
    const f = this.form;
    if (!f || f.busy) return;
    cx.spawn(async cx => {
      // Anything unexpected ends the spinner with a message instead of leaving "Checking…" forever.
      try { await this.submitSteps(cx, f); } catch (e) {
        if (this.form === f) { f.busy = null; f.errors = [...(f.errors ?? []), { field: "result", text: `Something went wrong: ${cleanForDisplay(String(e?.message ?? e), 200)}. Nothing more was done.` }]; }
        this.errors.push({ at: Date.now(), text: `create form: ${cleanForDisplay(String(e?.message ?? e), 200)}` });
        cx.notify();
      }
    });
  }

  async submitSteps(cx, f) {
    {
      f.busy = "Checking…"; f.errors = []; f.warnings = []; cx.notify();
      const { req, checks } = await this.checkFormPaths(cx);
      if (this.form !== f) return;
      // Something typed while the folders were being checked: the verdict is for the old values.
      if (!sameRequest(req, this.formRequest(), this.hostPlatform())) { f.busy = null; f.errors = currentErrors(f.errors, this.formPaths(), this.hostPlatform()); cx.notify(); return this.submitForm(cx); }
      const v = validateCreate(req, { platform: this.hostPlatform(), agents: this.agentList ?? [], existingNames: (this.sandboxes ?? []).map(s => s.name) });
      f.errors = v.errors; f.warnings = v.warnings;
      const missing = req.workspaces.filter(w => checks[w.host]?.res?.complete && !checks[w.host].res.exists);
      const notDir = req.workspaces.filter(w => checks[w.host]?.res?.complete && checks[w.host].res.exists && !checks[w.host].res.dir);
      for (const w of notDir) f.errors.push({ field: "workspace", path: w.host, text: `${w.host} is a file, not a folder.` });
      const verdict = checkAll(req.workspaces.map(w => ({ input: w.host, resolved: checks[w.host]?.res?.resolved ?? null, existing: checks[w.host]?.res?.complete ? checks[w.host].res.has : null })), this.guardOpts(), [...f.acknowledged]);
      const flagged = req.workspaces.find(w => checks[w.host]?.findings?.length)?.host;
      if (verdict.needs === "blocked") f.errors.push({ field: "workspace", path: flagged, text: "A folder is protected (see below). Choose a project folder instead." });
      if (verdict.needs === "confirm") f.errors.push({ field: "workspace", path: flagged, text: "Confirm the warnings below with \"Mount it anyway\" to continue." });
      if (f.errors.length) { f.busy = null; cx.notify(); return; }
      const n = v.normalized;
      let afterCreate = [], snapshot = null;
      if (f.mode === "duplicate" && f.src) {
        const tag = f.snapshot ? snapshotTag(f.source) : null;
        const plan = planDuplicate(f.src, { name: n.name, rules: f.rules, secrets: f.secrets, ports: f.ports, snapshotTag: tag, workspace: req.workspaces[0]?.host ?? null });
        afterCreate = plan.afterCreate;
        if (tag) { snapshot = { source: f.source, tag }; n.template = tag; n.pullNever = true; }
        f.plan = plan;
      }
      const git = await this.planFormGit(f, n.name);
      if (this.form !== f) return;
      if (git.errors.length) { f.busy = null; f.errors = git.errors.map(text => ({ field: "git", text })); cx.notify(); return; }
      const srcRow = snapshot ? (this.currentRows?.() ?? []).find(r => r.name === f.source) : null;
      const stopFirst = !!srcRow && srcRow.lifecycle !== "stopped";
      const summary = createSummary(n, { home: home() });
      const confirmWarn = f.warnings.filter(w => w.confirm).map(w => w.text);
      const otherWarn = f.warnings.filter(w => !w.confirm).map(w => w.text);
      const overridden = verdict.overridden.length ? [`Protected folders you chose to mount anyway: ${verdict.overridden.join(", ")}.`] : [];
      const dup = f.mode === "duplicate" && f.plan ? [`Copied from ${f.source}: ${f.plan.copied.join(" ")}`, `Not copied: ${f.plan.notCopied.join(" ")}`] : [];
      f.busy = null; cx.notify();
      const yes = await this.confirm({
        title: f.mode === "duplicate" ? `Create ${n.name} from ${f.source}?` : `Create ${n.name}?`,
        detail: [summary.join("\n"), ...(missing.length ? [`${missing.length === 1 ? "This folder doesn't exist yet. It's" : "These folders don't exist yet. They're"} created on this computer first, empty:\n${missing.map(w => safeText(w.host, { home: home(), max: 300 })).join("\n")}`] : []), ...dup, ...(git.lines.length ? [git.lines.join("\n")] : []), ...overridden, ...confirmWarn, ...otherWarn,
          ...(stopFirst ? [`${f.source} is ${srcRow.lifecycle}: Docker only snapshots a stopped sandbox, so it is stopped first (like Stop: ${srcRow.sessions?.working ? "agents working there are interrupted, " : ""}everything running in it ends). It isn't started again afterwards.`] : []),
          "sbx create starts the new sandbox (without opening an agent). It isn't added to Herdr; the next steps are offered afterwards."].join("\n\n"),
        confirmLabel: stopFirst ? "Stop source and create" : confirmWarn.length || overridden.length ? "Create anyway" : "Create",
        danger: stopFirst || confirmWarn.length > 0 || overridden.length > 0,
      });
      if (!yes) return;
      if (this.form !== f || !sameRequest(req, this.formRequest(), this.hostPlatform())) {
        if (this.form === f) { f.errors = [{ field: "result", text: "The form changed after the review. Nothing was created: review it again." }]; cx.notify(); }
        return;
      }
      for (const w of missing) {
        f.busy = `Creating the folder ${safeText(w.host, { home: home(), max: 120 })}…`; cx.notify();
        const before = checks[w.host].res.resolved;
        const made = await this.makeFolder(w.host);
        // The new folder must be a folder where the check said it would be (nothing swapped in meanwhile).
        const after = made.ok ? await this.checkFolder(w.host) : null;
        const bad = !made.ok ? `Couldn't create ${w.host}: ${made.text}` : !(after?.res?.complete && after.res.exists && after.res.dir) ? `${w.host} still isn't a folder after creating it.` : !samePath(after.res.resolved ?? "", before ?? "", this.hostPlatform()) ? `${w.host} now resolves to ${after.res.resolved}, not ${before}. Review it again.` : null;
        if (bad) { if (this.form === f) { f.busy = null; f.errors = [{ field: "result", text: `${bad} No sandbox was created.` }]; } cx.notify(); return; }
      }
      f.busy = "Starting…"; cx.notify();
      const deps = this.deps(cx, n.name);
      deps.progress = text => { if (this.form === f) f.busy = text; cx.notify(); };
      if (stopFirst) {
        const sdeps = this.deps(cx, f.source);
        sdeps.progress = deps.progress;
        const st = await lifecycle.stop(sdeps, f.source, { sessions: srcRow.sessions, skipConfirm: true, watch: false });
        if (!st.ok && !/already stopped/.test(st.text)) { f.busy = null; f.errors = [{ field: "result", text: `Couldn't stop ${f.source} for the snapshot: ${st.text}` }]; cx.notify(); return; }
      }
      const r = await lifecycle.create(deps, n, { afterCreate, snapshot });
      if (!r.ok) { f.busy = null; f.errors = [{ field: "result", text: r.text + (r.diagnostic?.detail ? ` ${r.diagnostic.detail}` : "") }]; this.errors.push({ at: Date.now(), text: `create ${n.name}: ${r.text}` }); cx.notify(); return; }
      let gitDone = null;
      if (git.plan || git.identity) {
        await this.refresh(cx); // the new row, for its project folder
        gitDone = await this.applyFormGit(n.name, git, deps.progress);
      }
      if (this.form === f) this.releaseForm();
      const nowRunning = (this.sandboxes ?? []).find(x => x.name === n.name)?.status === "running" || /running/.test(r.text);
      const cred = r.credentials ? credentialAdvice({ ...r.credentials, sandbox: n.name }) : null;
      this.results[n.name] = { ...r, kind: "create", at: Date.now(), ...(gitDone ? { level: gitDone.level === "success" ? r.level : "warning", text: r.text.replace(/ Next: |$/, m => ` ${gitDone.text}${m}`) } : {}), details: [...(cred ? cred.lines : r.details ?? []), ...(gitDone?.lines ?? [])], next: [
        ...(cred ? cred.actions.map(a => ({ ...a, terminal: true })) : []),
        ...(nowRunning ? [] : [{ id: "start", label: "Start" }]), { id: "register", label: "Add to Herdr" }, { id: "agent-flow", label: "Open agent" },
        { id: "shell-flow", label: "Open shell" }, { id: "docker-flow", label: "Open with sbx run" },
      ] };
      this.expanded = n.name;
      await this.refresh(cx);
    }
  }

  /** mkdir -p (or the PowerShell helper) for one folder the person asked for; { ok, text }. */
  async makeFolder(path) {
    const platform = this.hostPlatform();
    try {
      const a = mkdirArgv(path, { platform, ps1Path: platform === "win32" ? await this.helperPs1() : null });
      const r = await exec(a.command, a.args, { timeout: TIMEOUTS.list });
      if (r.code !== 0 || /error=/.test(r.stdout)) return { ok: false, text: cleanForDisplay(r.stderr || r.stdout, 200) || `exit ${r.code}` };
      this.form?.book.forget(path);
      return { ok: true };
    } catch (e) { return { ok: false, text: cleanForDisplay(String(e?.message ?? e), 200) }; }
  }

  createFolder(cx, path) {
    cx.spawn(async cx => {
      const yes = await this.confirm({ title: "Create this folder?", detail: `${safeText(path, { home: home(), max: 300 })}\n\nIt's created on this computer, empty. Nothing else changes.`, confirmLabel: "Create folder" });
      if (!yes) return;
      const f = this.form;
      // Only the folder the form shows now: the name or path may have changed while the dialog was open.
      if (!f || !this.formPaths().some(p => samePath(p, path, this.hostPlatform()))) {
        if (f) { f.errors = [...currentErrors(f.errors, this.formPaths(), this.hostPlatform()), { field: "result", path: this.formPaths()[0], text: "The workspace changed meanwhile; no folder was created. Check the new one." }]; cx.notify(); }
        return;
      }
      const platform = this.hostPlatform();
      const made = await this.makeFolder(path);
      if (!made.ok) f.errors = [{ field: "workspace", path, text: `Couldn't create the folder: ${made.text}` }];
      else {
        f.errors = f.errors.filter(e => !(e.path && samePath(e.path, path, platform)));
        await this.checkFolder(path);
      }
      cx.notify();
    });
  }

  pickInto(cx, state) {
    cx.spawn(async cx => {
      const p = await pickFolder({ prompt: "Use folder" }).catch(() => null);
      if (p && this.form) { state.set_value(p); await this.checkFolder(p); }
      cx.notify();
    });
  }

  // ---- drawing ----------------------------------------------------------------------------

  renderPathFindings(t, id, path) {
    const f = this.form;
    if (!path) return null;
    const c = f.book.get(this.expand(path));
    if (!c) return f.book.pending(this.expand(path)) ? h_flex().gap(6).items_center().text_size(12).text_color(t.muted).child(spinner(t)).child("Checking the folder…") : null;
    const rows = [];
    if (c.res?.complete && c.res.resolved && c.res.resolved !== c.input.replace(/[\\/]+$/, "")) rows.push(statusLine(t, `${id}-resolved`, "info", `Resolves to ${safeText(c.res.resolved, { home: home(), max: 300 })} (links followed).`));
    if (c.res && !c.res.complete) rows.push(statusLine(t, `${id}-unres`, "warning", `Couldn't resolve links${c.res.error ? ` (${c.res.error})` : ""}; checked as typed.`));
    for (const [k, x] of c.findings.entries()) rows.push(statusLine(t, `${id}-f${k}`, x.action === "block" ? "error" : "warning", safeText(x.message, { home: home(), max: 300 })));
    const w = worst(c.findings);
    const canOverride = w === "warn" || (w === "block" && this.settings.guard.allowBlockOverride && !c.findings.some(x => x.kind === "relative"));
    if (canOverride) {
      const key = c.input;
      rows.push(checkbox(t, `${id}-ack`, f.acknowledged.has(key), (on, cx) => { on ? f.acknowledged.add(key) : f.acknowledged.delete(key); cx.notify(); }, w === "block" ? "Mount it anyway (overrides workspace protection)" : "Mount it anyway"));
    }
    if (c.res?.complete && !c.res.exists) rows.push(h_flex().gap(6).items_center().child(statusLine(t, `${id}-missing`, "info", "Doesn't exist yet. It's created (empty) when you create the sandbox.")).child(button(t, `${id}-mkdir`, "Create folder…", (_e, cx) => this.createFolder(cx, c.input))));
    if (!c.findings.length && c.res?.complete && c.res.exists) rows.push(statusLine(t, `${id}-ok`, "success", "Folder checked: not a protected location."));
    return v_flex().gap(3).children(rows);
  }

  renderForm(t, cx) {
    const f = this.form, i = f.inputs;
    const body = v_flex().id("form").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(12).gap(10);
    const title = f.mode === "duplicate" ? `Duplicate ${f.source}` : "New sandbox";
    body.child(h_flex().items_center().gap(8).child(div().flex_1().text_size(14).font_semibold().child(title))
      .child(button(t, "form-cancel", "Cancel", (_e, cx) => { this.releaseForm(); cx.notify(); }, { kind: "ghost" })));
    if (f.loading) return body.child(h_flex().gap(8).items_center().text_color(t.muted).child(spinner(t)).child(`Reading ${f.source}'s configuration (sbx inspect, policy, secrets)…`));
    const shown = currentErrors(f.errors, this.formPaths(), this.hostPlatform());
    const err = k => shown.filter(e => e.field === k || e.field.startsWith(`${k}-`)).map(e => e.text).join(" ") || null;
    const agents = this.agentList ?? [];
    const suggestion = this.defaultSuggestion();

    if (f.mode === "duplicate" && f.plan) {
      body.child(card(t, "dup-preview", "What the copy gets", [
        ...f.plan.copied.map((x, k) => statusLine(t, `dup-c${k}`, "success", x)),
        ...f.plan.notCopied.map((x, k) => statusLine(t, `dup-n${k}`, "info", x)),
        this.caps.snapshot?.available !== false
          ? checkbox(t, "dup-snapshot", f.snapshot, (on, cx) => { f.snapshot = on; cx.notify(); }, "Also copy the sandbox's filesystem (snapshot with sbx template save)")
          : statusLine(t, "dup-nosnap", "info", this.caps.snapshot?.reason ?? "Snapshots aren't available."),
        ...(f.snapshot ? [statusLine(t, "dup-snapwarn", "warning", "The snapshot holds everything inside the source: installed tools, agent conversation histories and any sign-in files stored there. The copy can read them. The image stays in sbx's local store (sbx template ls/rm)."),
          statusLine(t, "dup-snapstop", "info", "Docker only snapshots a stopped sandbox: if the source is running, it is stopped first (after your confirmation) and stays stopped.")] : []),
      ], { subtitle: "Configuration is copied from sbx inspect. The source isn't changed." }));
    }

    body.child(field(t, "f-name", "Name", textInput(t, i.name, { a11y: "Sandbox name" }), { error: err("name"), hint: "Also its Herdr machine name and SSH host (<name>.sbx)." }));
    body.child(field(t, "f-agent", "Agent", h_flex().gap(4).flex_wrap().children(agents.length ? agents.map((a, k) =>
      chip(t, `agent-${a}`, a, f.agent === a, (_e, cx) => { f.agent = a; cx.notify(); }, { position: k + 1, size: agents.length })) : [spinner(t)]), { error: err("agent"), hint: "From this sbx's agent list (sbx settings: kit.shortcuts)." }));
    body.child(field(t, "f-ws", "Workspace", v_flex().gap(4)
      .child(h_flex().gap(6).items_center().child(div().flex_1().min_w(0).child(textInput(t, i.workspace, { a11y: "Workspace folder on this computer" })))
        .child(button(t, "ws-pick", "Choose…", (_e, cx) => this.pickInto(cx, i.workspace), { a11y: "Choose the workspace folder" }))
        .children([suggestion ? button(t, "ws-default", f.ws.auto ? "Default (follows the name)" : "Use default", (_e, cx) => { f.syncing = true; try { i.workspace.set_value(wsUseDefault(f.ws, suggestion)); } finally { f.syncing = false; } f.errors = currentErrors(f.errors, this.formPaths(), this.hostPlatform()); cx.notify(); }, { kind: "ghost", tooltip: suggestion }) : null].filter(Boolean))
        .child(button(t, "ws-check", "Check", (_e, cx) => cx.spawn(async cx => { const p = this.expand(i.workspace.value().trim()); if (p) { cx.notify(); await this.checkFolder(p); } cx.notify(); }), { kind: "ghost", a11y: "Check the workspace folder" })))
      .child(h_flex().gap(12).child(checkbox(t, "ws-ro", f.readOnly, (on, cx) => { f.readOnly = on; cx.notify(); }, "Read-only"))
        .children([this.flags.create?.clone !== false ? checkbox(t, "ws-clone", f.clone, (on, cx) => { f.clone = on; cx.notify(); }, "Private Git clone (the agent works on a clone; fetch with git fetch sandbox-<name>)") : null].filter(Boolean)))
      .children([this.renderPathFindings(t, "ws-find", i.workspace.value().trim())].filter(Boolean)),
    { error: err("workspace") ?? err("clone"), hint: "A folder on this computer. Inside the sandbox it appears at the same path; leave empty for none." }));

    body.child(field(t, "f-extra", "More folders", v_flex().gap(6)
      .children(f.extra.map((m, k) => v_flex().id(`mount-${k}`).gap(3)
        .child(h_flex().gap(6).items_center()
          .child(div().flex_1().min_w(0).child(textInput(t, m.host, { a11y: `Additional folder ${k + 1} on this computer` })))
          .child(div().w(190).child(textInput(t, m.target, { a11y: `Path inside the sandbox for folder ${k + 1}` })))
          .child(checkbox(t, `mount-ro-${k}`, m.readOnly, (on, cx) => { m.readOnly = on; cx.notify(); }, "Read-only"))
          .child(button(t, `mount-pick-${k}`, "Choose…", (_e, cx) => this.pickInto(cx, m.host), { kind: "ghost" }))
          .child(button(t, `mount-rm-${k}`, "Remove", (_e, cx) => { m.host.release?.(); m.target.release?.(); f.extra.splice(k, 1); cx.notify(); }, { kind: "ghost" })))
        .children([this.renderPathFindings(t, `mount-find-${k}`, m.host.value().trim())].filter(Boolean))))
      .child(h_flex().child(button(t, "mount-add", "Add folder", (_e, cx) => { f.extra.push(this.newMount()); cx.notify(); }, { kind: "ghost" }))),
    { hint: "Left: this computer. Right: where it appears inside the sandbox (absolute, e.g. /workspace/docs). Read-only by default." }));

    body.child(field(t, "f-res", "Resources", h_flex().gap(8).items_center()
      .child(div().text_size(12).text_color(t.dim).child("CPUs")).child(textInput(t, i.cpus, { width: 70, a11y: "CPUs (0 or empty: automatic)" }))
      .child(div().text_size(12).text_color(t.dim).child("Memory")).child(textInput(t, i.memory, { width: 90, a11y: "Memory, for example 8g" })),
    { error: err("cpus") ?? err("memory"), hint: "Empty: sbx decides (all CPUs up to 16; half the memory, 512 MiB–32 GiB)." }));
    if (this.hostPlatform() === "win32") {
      body.child(field(t, "f-disks", "Disks", div().text_size(12).text_color(t.muted).child("Not available from the panel on Windows yet. In PowerShell: $env:DOCKER_SANDBOXES_DOCKER_SIZE='30g'; sbx create … (DOCKER_SANDBOXES_ROOT_SIZE for the disk)."),
        { hint: "sbx sets disk sizes only when creating a sandbox." }));
    } else {
      body.child(field(t, "f-disks", "Disks", h_flex().gap(8).items_center()
        .child(div().text_size(12).text_color(t.dim).child("Disk")).child(textInput(t, i.rootSize, { width: 80, a11y: "Disk size, for example 40g (empty: 20g)" }))
        .child(div().text_size(12).text_color(t.dim).child("Docker disk")).child(textInput(t, i.dockerSize, { width: 80, a11y: "Docker disk size, for example 30g (empty: sbx default)" })),
      { error: err("rootSize") ?? err("dockerSize"), hint: `Optional. Disk: the sandbox's own files, 20g by default. Docker disk: images, containers and volumes of Docker inside the sandbox (/var/lib/docker), 10g by default or your sandbox.disk.dockerVolume setting. Set only when creating: sbx can't resize an existing sandbox.${f.mode === "duplicate" ? " sbx doesn't report the source's sizes, so set them here if it ran out of room." : ""}` }));
    }
    body.child(this.renderFormGit(t, f, err("git")));
    body.child(field(t, "f-skills", "Shared skills", h_flex().gap(4).children(SKILLS_MODES.map((m, k) => chip(t, `skills-${m}`, { default: "Default", readonly: "Read-only", readwrite: "Read-write", off: "Off" }[m], f.skills === m, (_e, cx) => { f.skills = m; cx.notify(); }, { position: k + 1, size: SKILLS_MODES.length }))),
      { hint: "Whether the sandbox sees the skills shared under Skills. Set once, at creation." }));
    body.child(field(t, "f-mcp", "MCP", v_flex().gap(4)
      .child(h_flex().gap(4).child(chip(t, "mcp-dynamic", "Dynamic", f.mcpMode === "dynamic", (_e, cx) => { f.mcpMode = "dynamic"; cx.notify(); }, { position: 1, size: 2 }))
        .child(chip(t, "mcp-static", "Static set", f.mcpMode === "static", (_e, cx) => { f.mcpMode = "static"; cx.notify(); }, { position: 2, size: 2 })))
      .children([f.mcpMode === "static" ? textInput(t, i.staticMcp, { a11y: "Registered MCP servers for the static set" }) : null].filter(Boolean)),
    { error: err("staticMcp"), hint: "Dynamic: no servers pre-loaded; load them later under MCP. Static: exactly these registered servers." }));
    body.child(field(t, "f-deny", "Block hosts", textInput(t, i.deny, { a11y: "Hosts to block for this sandbox" }), { error: err("deny"), hint: "Optional, for this sandbox only (sbx create --deny-network). A block can only narrow access." }));
    body.child(field(t, "f-ports", "Publish ports", textInput(t, i.publish, { a11y: "Ports to publish" }), { error: err("publish"), hint: "Optional: 8080 or 3000:8080. Bound to 127.0.0.1 unless you give another address." }));
    body.child(field(t, "f-kits", "Kits", textInput(t, i.kits, { a11y: "Additional kits" }), { error: err("kit"), hint: "Optional and experimental: mixins from a folder, ZIP, git+https:// or an image reference." }));
    body.child(field(t, "f-template", "Template", textInput(t, i.template, { a11y: "Template image" }), { error: err("template"), hint: "Optional: another image for the sandbox." }));
    for (const e of shown.filter(e => e.field === "result" || e.field === "source")) body.child(statusLine(t, `err-${e.field}`, "error", safeText(e.text, { home: home(), max: 600 })));
    for (const [k, w] of f.warnings.entries()) body.child(statusLine(t, `warn-${k}`, "warning", w.text));
    body.child(h_flex().gap(8).items_center().pt(4)
      .child(button(t, "form-submit", f.busy ? "Working…" : f.mode === "duplicate" ? "Review and create copy…" : "Review and create…", (_e, cx) => this.submitForm(cx), { kind: "primary", disabled: !!f.busy }))
      .children([f.busy ? h_flex().gap(6).items_center().text_size(12).text_color(t.muted).child(spinner(t)).child(f.busy) : null].filter(Boolean)));
    return body;
  }
}

export const validName = n => validSandboxName(n);
