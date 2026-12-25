// Docker Sandboxes for Herdr: the panel (opened from the command palette).
// UI and wiring only; decisions live in ./lib (pure, tested with Node).
//
// The same mod also draws its confirmation dialog: a copy opened with
// openOverlay({mod: "docker-sbx", kind: "dialog", props: {confirm}}) answers
// with run("docker-sbx.answer-<id>-yes|no"), which the panel receives through
// nextCommand(). Other copies: the button (views/button.js) and the approval popup (views/popup.js).
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import {
  agents, appHome, checking, closeOverlay, exec, hc, home, knownAgents, nextCommand, notify, openOverlay, props, readTextFile, run, setShared, shared, spaces,
  terminals, theme, updates, window,
} from "herdr";
import { OPEN_NETWORK_KEY } from "./lib/attention.js";
import { agentLaunch, findAgent, findSpace } from "./lib/agents.js";
import { assessProbe, compactProbe, ENV_STATE_LABEL, parseProbe, probeArgv, summarizeProbe } from "./lib/authprobe.js";
import { detectCapabilities } from "./lib/caps.js";
import { buildReport, classifySpawnError, diagnostic } from "./lib/diagnose.js";
import { diffStates, noteRequest, RESTART_AFTER_STOP_MS } from "./lib/external.js";
import { hcArgs, parseHcVersion, parseMachines } from "./lib/hc.js";
import * as lifecycle from "./lib/lifecycle.js";
import {
  buildRows, CONNECTION_LABEL, FILTERS, filterRows, LIFECYCLE_LABEL, rowActions, sortRows, SORTS, staleRegistrations, summarize,
} from "./lib/model.js";
import { nodePlatform, safeFolder, TIMEOUTS } from "./lib/platform.js";
import { cleanForDisplay, safeText } from "./lib/redact.js";
import { classifySbxError, parseDaemonStatus, parseDiagnose, parseList, parseVersion, sbxArgs } from "./lib/sbx.js";
import { assessSshConfig, parseSshConfig, sshArgs } from "./lib/ssh.js";
import { VERSION } from "./lib/version.js";
import { bulkConfirm, planBulk, runBulk } from "./lib/bulk.js";
import { deletePlan, envPairs, parseInspect } from "./lib/create.js";
import { parsePolicy } from "./lib/policy.js";
import { parseSecrets } from "./lib/secrets.js";
import { credentialAdvice, parseAuthMode } from "./lib/credentials.js";
import { shouldClosePanel } from "./lib/settings.js";
import { badge, button, chip, dot, spinner, tabs } from "./ui.js";
import { SandboxesView } from "./views/sandboxes.js";
import { CreateView } from "./views/create.js";
import { SettingsView } from "./views/settings.js";
import { DiagnosticsView } from "./views/diagnostics.js";
import { NetworkView } from "./views/network.js";
import { pendingSecret, SecretsView } from "./views/secrets.js";
import { McpView } from "./views/mcp.js";
import { SkillsView } from "./views/skills.js";
import { ButtonView } from "./views/button.js";
import { PopupView } from "./views/popup.js";
import { PortsView } from "./views/ports.js";
import { AgentsView } from "./views/agents.js";
import { GitView, pendingGit } from "./views/git.js";
import { approvalCounts } from "./lib/netfilter.js";

const MOD = "docker-sbx";
const POLL_MS = 5_000;
const STORE_KEY = "managed";   // {sandbox: {machine, removedAt, stoppedAt}}: registrations this panel removed
const STOPS_KEY = "stops";     // {sandbox: epoch ms}: verified stops, for external-restart reports
const PROBES_KEY = "probes";   // {sandbox: compact redacted sign-in snapshot}: the previous check, for comparison

// Section tabs. A section shows when its view module is part of this build.
const SECTIONS = [
  { id: "sandboxes", label: "Sandboxes", render: "renderList" },
  { id: "network", label: "Network", render: "renderNetwork", count: v => (v.net ? approvalCounts(v.net.approvals, v.net.ignore).pending : null) },
  { id: "ports", label: "Ports", render: "renderPorts" },
  { id: "agents", label: "Agents", render: "renderAgents" },
  { id: "secrets", label: "Secrets", render: "renderSecrets" },
  { id: "mcp", label: "MCP", render: "renderMcp" },
  { id: "skills", label: "Skills", render: "renderSkills" },
  { id: "settings", label: "Settings & diagnostics", render: "renderSettings" },
];

const readJson = (k, fallback) => { try { return JSON.parse(localStorage.getItem(k) ?? "") ?? fallback; } catch { return fallback; } };
const writeJson = (k, v) => localStorage.setItem(k, JSON.stringify(v));
const ago = ms => (ms < 2_000 ? "just now" : ms < 60_000 ? `${Math.round(ms / 1000)} s ago` : `${Math.round(ms / 60_000)} min ago`);

export default class DockerSandboxes extends View {
  init(_props, cx) {
    const p = props() ?? {};
    if (p.confirm) return this.initConfirm(p, cx);
    if (p.part === "button" || p.part === "toolbar") return this.initButton(p, cx);
    if (p.part === "approval" || p.part === "approval-place") return this.initPopup(p, cx);

    this.handle = cx.focus_handle();
    this.search = InputState.new({ placeholder: "Search sandboxes" });
    this.search.on("change", (_e, cx) => { this.query = this.search.value(); cx.notify(); });
    this.search.on("focus", () => { this.searchFocused = true; });
    this.search.on("blur", () => { this.searchFocused = false; });
    this.query = "";
    this.filter = "all";
    this.sort = "name";
    this.section = pendingSecret() ? "secrets" : "sandboxes";  // see SECTIONS; back to Secrets while a secret is being stored
    const fromAlert = !pendingSecret() && shared(OPEN_NETWORK_KEY) === true; // a network alert was clicked
    if (shared(OPEN_NETWORK_KEY)) setShared(OPEN_NETWORK_KEY, null);
    // Sections keep InputStates, which Desktop only allows in init() or an event handler, never in render.
    this.netState?.();
    if (fromAlert) { this.section = "network"; this.net.view = "approvals"; this.net.apView = "pending"; }
    if (!checking()) cx.spawn(async cx => { await this.loadNetPrefs?.(cx); });  // ignore list and alerts (lib/attention.js)
    this.secState?.();
    this.mcpState?.();
    this.skState?.();
    this.selecting = false;      // checkboxes on rows
    this.selected = new Set();   // sandbox names for bulk actions
    this.bulk = null;            // {action, running, index, total, current, results, failed, cancel}
    this.form = null;            // New sandbox / Duplicate (views/create.js)
    this.gitPage = null;         // Git and GitHub of one sandbox (views/git.js)
    this.gits = {};              // sandbox → what git and GitHub are set to (redacted)
    this.hostGit = null;         // this computer's gh accounts and git identity
    this.loadSettings();
    this.ensureSettingsInputs();  // InputStates: init only (see above)
    this.width = 900;
    this.sandboxes = null;       // null until the first successful list
    this.machines = [];
    this.listError = null;       // a diagnostic for the whole panel
    this.machinesError = null;
    this.lastRefresh = 0;
    this.refreshing = false;
    this.ops = {};               // sandbox → {kind, progress}
    this.results = {};           // sandbox → {level, text, diagnostic, at}
    this.notices = [];           // external changes and panel-wide results
    this.errors = [];            // for the report (redacted there)
    this.pending = {};           // confirm id → resolve
    this.requests = [];
    this.prevStates = null;
    this.expanded = null;
    this.tools = {};
    this.build = null;
    this.versions = {};
    this.caps = {};
    this.flags = {};
    this.capWarnings = [];
    this.ssh = null;
    this.checks = null;
    this.daemon = null;
    this.copied = false;
    this.bootQueue = Promise.resolve();
    // A GitHub token was being typed in a terminal: back to that sandbox's page, which goes on.
    if (pendingGit() && !fromAlert && !pendingSecret()) this.openGitPage(null, pendingGit().name);
    if (checking()) return;

    cx.spawn(async cx => {
      await this.loadHostInfo();
      if (this.gitPage) this.loadHostGit(cx);
      cx.notify();
      await this.refresh(cx);
      await this.detect(cx);
    });
    cx.spawn(async cx => {
      for (;;) {
        const c = await nextCommand();
        const m = /^answer-(\w+)-(yes|no)$/.exec(c);
        if (m && this.pending[m[1]]) { this.pending[m[1]](m[2] === "yes"); delete this.pending[m[1]]; }
        else if (c === "refresh") await this.refresh(cx);
        else if (c === "focus") this.handle.focus();
        cx.notify();
      }
    });
    cx.timer.every(POLL_MS, cx => {
      // Poll only while the window is presented; render() restarts work when it comes back.
      if (window()?.visible === false || this.refreshing) return;
      this.refresh(cx);
    });
    // Section work that has its own pace (network activity at the chosen interval, approvals).
    cx.timer.every(1_000, cx => {
      if (window()?.visible === false) return;
      this.networkTick?.(cx);
      this.secretsTick?.(cx);
      this.gitTick?.(cx);
    });
  }

  /** A section was chosen (or Refresh pressed in it): load what it shows. */
  onSection(id, cx) {
    const enter = { network: "enterNetwork", secrets: "enterSecrets", mcp: "enterMcp", skills: "enterSkills", ports: "enterPorts", agents: "enterAgents" }[id];
    if (enter && typeof this[enter] === "function") this[enter](cx);
  }

  // ---- host facts (once per open) -----------------------------------------------

  async loadHostInfo() {
    const base = appHome().replace(/[\\/]+$/, "") + "/data/docker-sbx/";
    try { this.tools = JSON.parse((await readTextFile(base + "tools.json")) ?? "{}") ?? {}; } catch { this.tools = {}; }
    try { this.build = JSON.parse((await readTextFile(base + "build.json")) ?? "null"); } catch { this.build = null; }
    const u = updates();
    this.versions.desktop = u?.app?.version ?? null;
    this.versions.hc = u?.core?.version ?? null;
  }

  tool(name) { return typeof this.tools[name] === "string" && this.tools[name] ? this.tools[name] : name; }

  /**
   * env: only disk sizes for sbx create (lib/create.js envPairs validates names and values). Herdr's
   * exec can't set variables, so sbx is started through /usr/bin/env with NAME=value arguments.
   */
  sbx(argv, timeout = TIMEOUTS.list, env = null) {
    const pairs = envPairs(env);
    if (!pairs.length) return exec(this.tool("sbx"), argv, { timeout });
    if (this.hostPlatform() === "win32") throw new Error("Disk sizes can't be set from the panel on Windows yet.");
    const tool = this.tool("sbx");
    if (tool.includes("=")) throw new Error("the sbx path contains '=', so it can't be started through env");
    return exec("/usr/bin/env", [...pairs, tool, ...argv], { timeout });
  }
  runSsh(argv, timeout = TIMEOUTS.info) { return exec(this.tool("ssh"), argv, { timeout }); }
  async hcRun(argv, timeout) {
    // exec gives a real timeout; herdr's hc() is the fallback when hc isn't on this PATH.
    try { return await exec(this.tool("hc"), argv, { timeout: timeout ?? TIMEOUTS.list }); }
    catch (e) {
      if (/time/i.test(String(e?.message ?? e))) throw e;
      return hc(argv);
    }
  }

  async detect(cx) {
    const text = async (f, argv) => { try { const r = await f(argv); return r.code === 0 ? r.stdout : r.stdout || null; } catch { return null; } };
    const [sbxV, hcV, sbxHelp, runHelp, setupHelp, hcMachine, hcAdd, createHelp, policyHelp, approvalHelp, secretHelp, mcpHelp, skillsHelp, templateHelp] = await Promise.all([
      text(a => this.sbx(a, TIMEOUTS.info), sbxArgs.version()),
      text(a => this.hcRun(a, TIMEOUTS.info), hcArgs.version()),
      text(a => this.sbx(a, TIMEOUTS.info), ["--help"]),
      text(a => this.sbx(a, TIMEOUTS.info), ["run", "--help"]),
      text(a => this.sbx(a, TIMEOUTS.info), ["setup", "ssh", "--help"]),
      text(a => this.hcRun(a, TIMEOUTS.info), ["machine", "--help"]),
      text(a => this.hcRun(a, TIMEOUTS.info), ["machine", "add", "--help"]),
      ...[["create"], ["policy"], ["policy", "approval"], ["secret"], ["mcp"], ["skills"], ["template"]].map(c => text(a => this.sbx(a, TIMEOUTS.info), [...c, "--help"])),
    ]);
    try { Object.assign(this.versions, (() => { const v = parseVersion(sbxV); return { sbxClient: v.client, sbxServer: v.server, sbxApi: v.apiVersion }; })()); } catch { /* not JSON */ }
    this.versions.hc = parseHcVersion(hcV) ?? this.versions.hc;
    const d = detectCapabilities({ sbx: sbxHelp, sbxRun: runHelp, sbxSetupSsh: setupHelp, hcMachine, hcMachineAdd: hcAdd,
      sbxCreate: createHelp, sbxPolicy: policyHelp, sbxPolicyApproval: approvalHelp, sbxSecret: secretHelp, sbxMcp: mcpHelp, sbxSkills: skillsHelp, sbxTemplate: templateHelp },
      { sbx: this.versions.sbxClient, hc: this.versions.hc });
    this.caps = d.caps; this.flags = d.flags; this.capWarnings = d.warnings;
    try {
      const r = await this.runSsh(sshArgs.config("sbx-check"));
      this.ssh = r.code === 0 ? assessSshConfig(parseSshConfig(r.stdout)) : { configured: false, warnings: [] };
    } catch (e) { this.ssh = { configured: false, warnings: [], missing: classifySpawnError("ssh", e) === "ssh-missing", error: cleanForDisplay(String(e?.message ?? e), 160) }; }
    cx.notify();
  }

  // ---- polling --------------------------------------------------------------------

  async refresh(cx) {
    if (this.refreshing) return;
    this.refreshing = true;
    cx.notify();
    try {
      let r;
      try { r = await this.sbx(sbxArgs.list()); }
      catch (e) { r = { spawnError: classifySpawnError("sbx", e) }; }
      if (r.spawnError) this.listError = diagnostic(r.spawnError);
      else if (r.code !== 0) {
        const code = classifySbxError(r.stderr);
        this.listError = diagnostic(code, { detail: code === "sbx-failed" ? cleanForDisplay(r.stderr, 300) : undefined });
        if (code === "sbx-daemon-down" || code === "sbx-failed") {
          try { this.daemon = parseDaemonStatus((await this.sbx(sbxArgs.daemonStatus())).stdout).status; } catch { /* keep */ }
        }
      } else {
        try {
          const list = parseList(r.stdout);
          this.observe(list);
          this.sandboxes = list;
          this.listError = null;
          this.daemon = "running";
        } catch { this.listError = diagnostic("sbx-unsupported", { detail: "sbx ls --json printed something other than JSON." }); }
      }
      try {
        const m = await this.hcRun(hcArgs.machines());
        if (m.code === 0) { this.machines = parseMachines(m.stdout); this.machinesError = null; }
        else this.machinesError = diagnostic("hc-failed", { detail: cleanForDisplay(m.stderr, 200) });
      } catch (e) { this.machinesError = diagnostic(classifySpawnError("hc", e)); }
      this.lastRefresh = Date.now();
    } finally {
      this.refreshing = false;
      cx.notify();
    }
  }

  /** External changes between polls: shown once, never acted on. */
  observe(list) {
    const next = new Map(list.map(s => [s.name, s.status]));
    const stops = this.recentStops();
    for (const c of diffStates(this.prevStates, next, this.requests, stops, Date.now())) {
      if (this.ops[c.sandbox]) continue; // our own operation's intermediate states
      this.notices = [...this.notices.filter(n => n.sandbox !== c.sandbox), { id: `${c.sandbox}-${Date.now()}`, sandbox: c.sandbox, level: c.restartedAfterStop ? "warning" : "info", text: c.message }].slice(-6);
      if (c.restartedAfterStop) notify({ title: `${c.sandbox} started again`, body: c.message, level: "warning" });
    }
    this.prevStates = next;
  }

  recentStops() {
    const all = readJson(STOPS_KEY, {});
    const now = Date.now();
    const kept = Object.fromEntries(Object.entries(all).filter(([, at]) => now - at < RESTART_AFTER_STOP_MS));
    if (Object.keys(kept).length !== Object.keys(all).length) writeJson(STOPS_KEY, kept);
    return kept;
  }

  // ---- operations -------------------------------------------------------------------

  store() {
    return {
      get: n => readJson(STORE_KEY, {})[n] ?? null,
      set: (n, rec) => writeJson(STORE_KEY, { ...readJson(STORE_KEY, {}), [n]: rec }),
      remove: n => { const all = readJson(STORE_KEY, {}); delete all[n]; writeJson(STORE_KEY, all); },
    };
  }

  deps(cx, name) {
    return {
      sbx: (argv, timeout, env) => this.sbx(argv, timeout, env),
      hc: (argv, timeout) => this.hcRun(argv, timeout),
      ssh: (argv, timeout) => this.runSsh(argv, timeout),
      sleep: ms => cx.sleep(ms),
      now: () => Date.now(),
      progress: text => { if (this.ops[name]) this.ops[name].progress = text; cx.notify(); },
      confirm: spec => this.confirm(spec),
      store: this.store(),
      recordEnv: (sandbox, outcome) => { this.envChecks = { ...(this.envChecks ?? {}), [sandbox]: { ...outcome, at: Date.now() } }; },
      note: (sandbox, action) => { this.requests = noteRequest(this.requests, sandbox, action, Date.now()); },
      caps: this.caps, flags: this.flags, localHc: this.versions.hc,
      // Windows installs Herdr Core in a sandbox itself (lib/coreinstall.js).
      platform: this.hostPlatform(),
      curl: (argv, timeout) => this.curl(argv, timeout),
      readFile: path => readTextFile(path),
      appHome: appHome(),
      nonce: () => Math.random().toString(36).slice(2, 12).padEnd(6, "0"),
    };
  }

  /** Opens the confirmation dialog (this mod, as a Herdr dialog) and waits for the answer. */
  confirm(spec) {
    const id = Math.random().toString(36).slice(2, 10);
    return new Promise(resolve => {
      this.pending[id] = resolve;
      openOverlay({ mod: MOD, kind: "dialog", modal: true, width: 480, props: { confirm: { ...spec, id } } });
    });
  }

  act(cx, name, kind, row) {
    if (this.ops[name]) return;
    this.ops[name] = { kind, progress: "Starting…" };
    delete this.results[name];
    this.expanded = name;
    cx.spawn(async cx => {
      const deps = this.deps(cx, name);
      let result;
      const boots = ["start", "restart", "register", "restore", "agent-flow", "shell-flow", "docker-flow"].includes(kind);
      const runIt = async () => {
        switch (kind) {
          case "start": case "restore": return lifecycle.start(deps, name);
          case "stop": return lifecycle.stop(deps, name, { sessions: row?.sessions });
          case "restart": return lifecycle.restart(deps, name, { sessions: row?.sessions });
          case "delete": return this.deleteAction(deps, row);
          case "agent-flow": case "shell-flow": return this.openFlow(cx, deps, name, kind === "agent-flow" ? "agent" : "shell");
          case "docker-flow": { const s = await lifecycle.start(deps, name); if (!s.ok) return s; await this.refresh(cx); return this.openDockerLauncher(this.currentRows().find(r => r.name === name)); }
          case "register": return lifecycle.register(deps, name);
          case "register-install": return lifecycle.register(deps, name, { assumeInstall: true });
          case "unregister": return lifecycle.unregister(deps, name);
          case "repair": return lifecycle.repair(deps, name);
          case "update-core": return lifecycle.updateCore(deps, name);
          case "agent": case "resume": case "new-agent": case "shell": return this.openSession(row, kind, deps);
          case "prepare-env": return this.prepareEnvAction(deps, row);
          case "docker-agent": return this.openDockerLauncher(row);
          case "check-signin": return this.checkSignin(deps, row);
          default: return { ok: false, level: "error", text: `Unknown action ${kind}` };
        }
      };
      try {
        if (boots) {
          // Concurrent boots can exceed sbx's start deadline: one at a time.
          const prev = this.bootQueue;
          let release;
          this.bootQueue = new Promise(r => (release = r));
          if (this.ops[name]) this.ops[name].progress = "Waiting for another sandbox to finish starting…";
          cx.notify();
          await prev;
          try { result = await runIt(); } finally { release(); }
        } else result = await runIt();
      } catch (e) {
        result = { ok: false, level: "error", text: `Unexpected error: ${cleanForDisplay(String(e?.message ?? e), 200)}` };
      }
      if (kind === "stop" && result?.ok) writeJson(STOPS_KEY, { ...readJson(STOPS_KEY, {}), [name]: Date.now() });
      delete this.ops[name];
      this.results[name] = { ...result, kind, at: Date.now() };
      if (!result.ok && !result.cancelled) this.errors.push({ at: Date.now(), text: `${kind} ${name}: ${result.text}${result.diagnostic?.detail ? ` (${result.diagnostic.detail})` : ""}` });
      if (result.followUp?.action === "login") this.openLogin(result.followUp.machine);
      // The new or focused session is behind the panel; close it unless there's something to read.
      if (shouldClosePanel(kind, result, this.settings)) { const overlay = props()?.overlay; if (overlay) { closeOverlay(overlay); return; } }
      await this.refresh(cx);
    });
  }

  /** A row's button: management actions open a form or a plan first; the rest run directly. */
  rowAction(cx, row, id) {
    if (id === "duplicate") return this.openDuplicate(cx, row);
    return this.act(cx, row.name, id, row);
  }

  currentRows() {
    return this.sandboxes ? buildRows({
      sandboxes: this.sandboxes, machines: this.machines, spaces: spaces(), agents: agents(), terminals: terminals(),
      managed: readJson(STORE_KEY, {}), localHc: this.versions.hc,
    }) : [];
  }

  hostPlatform() { return this.build?.host?.platform ?? nodePlatform(window()?.platform) ?? "linux"; }

  /** After New sandbox: add to Herdr (starting it after a confirmation), then open the agent or a shell. */
  async openFlow(cx, deps, name, kind) {
    const r = await lifecycle.register(deps, name);
    if (!r.ok) return r;
    await this.refresh(cx);
    const row = this.currentRows().find(x => x.name === name);
    if (!row) return { ok: false, level: "error", text: `${name} disappeared.` };
    if (kind === "agent" && !row.agentKey) return { ...r, text: `${r.text} No agent is configured for ${name}; use Open shell.` };
    return this.openSession(row, kind, deps);
  }

  /** Delete: show what goes and what stays, then forget the Herdr machine and sbx rm. */
  async deleteAction(deps, row, { skipConfirm = false } = {}) {
    deps.progress(`Reading what ${row.name} holds…`);
    const json = async argv => { try { const r = await this.sbx(argv, TIMEOUTS.info); return r.code === 0 ? r.stdout : null; } catch { return null; } };
    const [ins, sec, pol] = await Promise.all([json(["--no-input", "inspect", row.name, "--json"]), json(["--no-input", "secret", "ls", "--sandbox", row.name, "--json"]), json(["--no-input", "policy", "ls", row.name, "--json"])]);
    let info = null, secrets = [], rules = [];
    try { info = ins ? parseInspect(ins) : null; } catch { info = null; }
    // Only what is scoped to this sandbox by name (not relying on sbx's filter alone).
    const mine = x => x.scope === "sandbox" && (x.sandbox === row.name || x.appliesTo === row.name);
    try { secrets = sec ? parseSecrets(sec).secrets.filter(mine) : []; } catch { /* unknown */ }
    try { rules = pol ? parsePolicy(pol).rules.filter(x => x.network && mine(x)) : []; } catch { /* unknown */ }
    const plan = deletePlan(row, info, { secrets, rules });
    const detail = [
      `State: ${row.lifecycle}${row.registration.machine ? `; Herdr machine "${row.registration.machine}" (${row.connection ?? row.registration.kind})` : "; not in Herdr"}.`,
      plan.sessions, plan.herdr,
      `Deleted: ${plan.removes.join(" ")}`,
      `Kept: ${plan.keeps.join(" ")}`,
      ...plan.unknown,
      `Workspace folders: ${(row.workspaces ?? []).join(", ") || "none"}.`,
      "This can't be undone.",
    ].filter(Boolean).join("\n\n");
    if (!skipConfirm) {
      const yes = await this.confirm({ title: `Delete ${row.name}?`, detail, confirmLabel: row.sessions?.working ? "Delete anyway" : `Delete ${row.name}`, danger: true });
      if (!yes) return { ok: false, level: "info", text: "Cancelled. Nothing was changed.", cancelled: true };
    }
    const r = await lifecycle.remove(deps, row.name, { skipConfirm: true });
    if (r.ok && (secrets.length || rules.length)) {
      const [sec2, pol2] = await Promise.all([json(["--no-input", "secret", "ls", "--sandbox", row.name, "--json"]), json(["--no-input", "policy", "ls", "--json"])]);
      let leftS = 0, leftR = 0;
      try { leftS = sec2 ? parseSecrets(sec2).secrets.filter(mine).length : 0; } catch { /* unknown */ }
      try { leftR = pol2 ? parsePolicy(pol2).rules.filter(x => x.network && mine(x)).length : 0; } catch { /* unknown */ }
      return { ...r, text: `${r.text} ${leftS || leftR ? `Still stored for ${row.name}: ${leftS} secret${leftS === 1 ? "" : "s"}, ${leftR} rule${leftR === 1 ? "" : "s"} (see Secrets and Network).` : `No secrets or rules for ${row.name} remain.`}` };
    }
    return r;
  }

  /** Bulk: one confirmation, then one sandbox at a time, results by name. */
  runBulkAction(cx, action, names, rows) {
    if (this.bulk?.running) return;
    const plan = planBulk(action, names, rows);
    cx.spawn(async cx => {
      const c = bulkConfirm(action, plan);
      if (c && !(await this.confirm(c))) return;
      const b = this.bulk = { action, running: true, index: 0, total: plan.run.length, current: null, results: null, failed: [], cancel: false };
      cx.notify();
      const out = await runBulk(action, plan, {
        op: async (a, row) => {
          const deps = this.deps(cx, row.name);
          this.ops[row.name] = { kind: a, progress: "Waiting…" };
          try {
            switch (a) {
              case "start": return await lifecycle.start(deps, row.name);
              case "stop": return await lifecycle.stop(deps, row.name, { sessions: row.sessions, skipConfirm: true, watch: false });
              case "restart": { const s = await lifecycle.stop(deps, row.name, { sessions: row.sessions, skipConfirm: true, watch: false }); return s.ok ? await lifecycle.start(deps, row.name) : s; }
              case "register": return await lifecycle.register(deps, row.name);
              case "unregister": return await lifecycle.unregister(deps, row.name, { skipConfirm: true });
              case "delete": return await this.deleteAction(deps, row, { skipConfirm: true });
              default: return { ok: false, level: "error", text: "Unknown action." };
            }
          } finally {
            if (a === "stop" || a === "restart") writeJson(STOPS_KEY, { ...readJson(STOPS_KEY, {}), [row.name]: Date.now() });
            delete this.ops[row.name];
          }
        },
        stateOf: async n => { await this.refresh(cx); return this.sandboxes?.find(s => s.name === n)?.status ?? null; },
        onProgress: p => { b.index = p.index; b.current = p.name; cx.notify(); },
        cancelled: () => b.cancel,
      });
      b.running = false; b.results = out.results; b.failed = out.failed;
      this.selected = new Set(out.failed);
      for (const r of out.results.filter(r => r.outcome === "failed")) this.errors.push({ at: Date.now(), text: `${action} ${r.name}: ${r.text}` });
      cx.notify();
    });
  }

  async openSession(row, kind, deps) {
    if (!row?.machine || row.connection !== "connected") return { ok: false, level: "error", text: `${row?.name} isn't connected in Herdr.` };
    if (row.lifecycle !== "running") return { ok: false, level: "error", text: `Start ${row.name} first.` };
    const machine = row.machine.name;
    const folder = safeFolder(row.folder, "linux"); // sandboxes are Linux VMs
    // New terminals must get Docker's environment (proxy, certificates, CODEX_HOME);
    // checked against Docker's current one before every launch, refreshed only when different.
    const env = await lifecycle.prepareEnv(deps, row.name);
    const withEnv = r => env.text ? { ...r, level: env.ok ? r.level : "warning", text: `${r.text} ${env.text}` } : r;
    const { space } = findSpace(spaces(), machine, folder);
    if (kind === "shell") {
      if (space) run("tab.new", { space: space.id, ...(folder ? { folder } : {}) });
      else run("space.new", { machine, name: row.name, ...(folder ? { folder } : {}) });
      return withEnv({ ok: true, launched: true, level: "success", text: `Opened a shell in ${row.name}${folder ? ` (${folder})` : ""}.` });
    }
    let entries;
    try { entries = await knownAgents({ on: machine }); }
    catch (e) { return { ok: false, level: "error", text: `Herdr couldn't check the agents in ${row.name}: ${cleanForDisplay(String(e?.message ?? e), 200)}` }; }
    const launch = agentLaunch(entries, row.agentKey, { resume: kind === "resume" });
    if (launch.error) return { ok: false, level: "error", text: launch.text };
    if (kind === "agent") {
      const existing = findAgent(agents(), space?.id ?? null, row.agentKey, terminals(), machine);
      if (existing) {
        if (existing.how === "agent") { if (space) run("space.select", { id: space.id }); run("agent.focus", { terminal: existing.address }); }
        else run("pane.focus", { terminal: existing.address });
        // A session started before the environment was fixed keeps its old environment.
        const stale = env.changed ? ` It was started before Herdr used Docker's environment: if it answers 401, close it and use New agent session.` : "";
        return withEnv({ ok: true, launched: true, level: env.changed ? "warning" : "info", text: `${launch.name} is already open in ${row.name}; focused it. Use New agent session for another.${stale}` });
      }
    }
    if (space) run("tab.new", { space: space.id, argv: launch.argv, ...(folder ? { folder } : {}) });
    else run("space.new", { machine, name: row.name, argv: launch.argv, ...(folder ? { folder } : {}) });
    return withEnv({ ok: true, launched: true, level: "success", text: `${kind === "resume" ? "Resumed" : "Opened"} ${launch.name} in ${row.name}${folder ? ` (${folder})` : ""}.` });
  }

  /** Explicit "Use Docker's environment in Herdr" (offered by the sign-in check). */
  async prepareEnvAction(deps, row) {
    if (row?.lifecycle !== "running") return { ok: false, level: "error", text: `Start ${row?.name} first.` };
    const e = await lifecycle.prepareEnv(deps, row.name);
    if (!e.ok) return { ok: false, level: "warning", text: e.text };
    return { ok: true, level: "success", text: e.changed ? `${e.text} Close agents that were started before, then open a new session.` : `Herdr in ${row.name} already uses Docker's environment. ${e.detail ?? ""}`.trim() };
  }

  /** Docker's own agent launcher (`sbx run --name`) in a terminal on this computer. The agent then
   *  starts exactly as it does outside Herdr; Herdr shows the terminal without agent status. */
  openDockerLauncher(row) {
    if (row?.lifecycle !== "running" || !this.sandboxes?.some(s => s.name === row.name)) return { ok: false, level: "error", text: `${row?.name} isn't running.` };
    run("space.new", { machine: "", name: `${row.name} (sbx run)`, argv: [this.tool("sbx"), ...sbxArgs.attach(row.name)] });
    return { ok: true, launched: true, level: "success", text: `Opened ${row.agent ?? "the agent"} in ${row.name} with Docker's launcher (sbx run) in a terminal on this computer.` };
  }

  /** A read-only, redacted snapshot of what decides the agent's sign-in, compared with the previous one. */
  async checkSignin(deps, row) {
    if (row?.lifecycle !== "running") return { ok: false, level: "error", text: `Start ${row?.name} first: the check never starts a sandbox.` };
    deps.progress("Reading the sign-in state inside the sandbox (read-only)…");
    let x;
    try { x = await this.sbx(probeArgv(row.name), TIMEOUTS.info); }
    catch (e) { return { ok: false, level: "error", text: `The check couldn't run: ${cleanForDisplay(String(e?.message ?? e), 200)}` }; }
    const cur = parseProbe(x.stdout);
    const all = readJson(PROBES_KEY, {});
    const findings = assessProbe(cur, all[row.name] ?? null);
    if (cur.complete) writeJson(PROBES_KEY, { ...all, [row.name]: compactProbe(cur) });
    this.probeFindings = { ...(this.probeFindings ?? {}), [row.name]: { time: cur.time, findings, auth: cur["auth.present"] === "yes" ? `${cur["auth.mode"] ?? "?"} mode, refreshed ${cur["auth.last_refresh"] ?? "?"}` : "absent",
      config: cur.config.filter(l => /model_provider|base_url|forced_login|credentials_store/.test(l)).join("; ") || (cur["config.present"] === "yes" ? "present" : "absent"),
      codex: Object.values(cur.procs).filter(p => /codex/.test(p.info?.comm ?? "")).length } };
    // 0.3.0: one verdict (healthy / mismatched / stale / unknown) plus sign-in signals; the repair is
    // offered only when the current Core (or what it just started) lacks Docker's environment.
    const sum = summarizeProbe(cur, findings);
    // Docker's credential store is a separate question from the environment (0.4.0): say which.
    let cred = null;
    try { const ins = await this.sbx(["--no-input", "inspect", row.name, "--json"], TIMEOUTS.info); if (ins.code === 0) cred = parseAuthMode(JSON.parse(ins.stdout)?.auth_mode); } catch { /* unknown */ }
    if (cred?.configured === false) sum.details = [...(sum.details ?? []), ...credentialAdvice({ agent: row.agent ?? row.agentKey, service: cred.service, sandbox: row.name }).lines];
    const text = !cur.complete ? `The check didn't finish${x.code ? ` (exit ${x.code})` : ""}. ${sum.summary}`
      : [`${ENV_STATE_LABEL[sum.env]} (${cur.time}).`, sum.summary,
        sum.signals.length ? `Sign-in signals: ${sum.signals.map(f => f.text).join(" ")} If prompts fail with 401, a restart has restored sign-in in testing; it is a recovery step, not a fix.` : null,
      ].filter(Boolean).join(" ");
    const fix = sum.fix === "prepare-env" ? { label: "Use Docker's environment in Herdr", action: "prepare-env" } : sum.fix === "restart" ? { label: "Restart (recovery)…", action: "restart" } : null;
    const credText = cred?.configured === false ? ` Docker holds no ${cred.service ?? "provider"} credential for this sandbox (auth: ${cred.raw}): the agent starts signed out until you sign in (see Details).` : "";
    return { ok: cur.complete, level: cur.complete ? (credText && sum.level === "success" ? "warning" : sum.level) : "error", text: text + credText, details: sum.details, ...(fix ? { diagnostic: { fix } } : {}) };
  }

  /** curl on this computer (Windows 10+ ships curl.exe). Callers pass --proto =https and a fixed URL. */
  curl(argv, timeout) { return exec(this.hostPlatform() === "win32" ? "curl.exe" : "curl", argv, { timeout }); }

  /** sbx's own interactive command in a terminal on this computer (it prompts or signs in itself). */
  openSbxTerminal(argv, title) {
    if (!Array.isArray(argv) || !argv.every(a => typeof a === "string")) return;
    run("space.new", { machine: "", name: title ?? "Docker Sandboxes", argv: [this.tool("sbx"), ...argv] });
    const overlay = props()?.overlay;
    if (overlay) closeOverlay(overlay); // the prompt needs the keyboard
  }

  openLogin(machine) {
    // A terminal on this computer (machine ""), where the person answers the login.
    run("space.new", { machine: "", name: `Log in to ${machine}`, argv: ["hc", "machine", "login", machine] });
  }

  panelAction(action, cx, extra) {
    cx.spawn(async cx => {
      const deps = this.deps(cx, "_panel");
      let r;
      if (action === "daemon-start") {
        try { const x = await this.sbx(sbxArgs.daemonStart(), TIMEOUTS.info); r = x.code === 0 ? { ok: true, level: "success", text: "Started the Docker Sandboxes daemon." } : { ok: false, level: "error", text: cleanForDisplay(x.stderr, 300) }; }
        catch (e) { r = { ok: false, level: "error", text: diagnostic(classifySpawnError("sbx", e)).title }; }
      } else if (action === "setup-ssh") {
        r = await lifecycle.setupSshEndpoint(deps);
        await this.detect(cx);
      } else if (action === "forget-stale") r = await lifecycle.forgetStale(deps, extra);
      else if (action === "diagnose") {
        try { const x = await this.sbx(sbxArgs.diagnose(), 90_000); this.checks = parseDiagnose(x.stdout); r = null; }
        catch (e) { r = { ok: false, level: "error", text: `sbx diagnose failed: ${cleanForDisplay(String(e?.message ?? e), 200)}` }; }
      } else if (action === "redetect") { await this.detect(cx); r = null; }
      if (r) this.notices = [...this.notices, { id: `panel-${Date.now()}`, level: r.level, text: r.text, diagnostic: r.diagnostic }].slice(-6);
      await this.refresh(cx);
    });
  }

  report(rows, stale) {
    return buildReport({
      mod: { version: VERSION, build: this.build?.buildId ?? "development copy", commit: this.build?.commit ?? null },
      host: { platform: this.build?.host?.platform ?? nodePlatform(window()?.platform) ?? null, arch: this.build?.host?.arch ?? null },
      versions: this.versions, daemon: this.daemon, checks: this.checks ?? [], caps: this.caps,
      warnings: this.capWarnings, ssh: this.ssh, rows, stale, errors: this.errors, probes: this.probeFindings ?? {}, envChecks: this.envChecks ?? {},
    }, home());
  }

  // ---- render -----------------------------------------------------------------------

  render(cx) {
    const p = props() ?? {};
    if (p.confirm) return this.renderConfirm(p, cx);
    if (p.part === "button" || p.part === "toolbar") return this.renderButton(cx, p);
    if (p.part === "approval-place") return this.renderPopupPlace(p);
    if (p.part === "approval") return this.renderPopup(p);
    const t = theme();
    const rows = this.sandboxes ? buildRows({
      sandboxes: this.sandboxes, machines: this.machines, spaces: spaces(), agents: agents(), terminals: terminals(),
      managed: readJson(STORE_KEY, {}), localHc: this.versions.hc,
    }) : [];
    const stale = this.sandboxes ? staleRegistrations(this.machines, this.sandboxes) : [];
    const narrow = this.width < 640;

    return v_flex().id("root").size_full().min_h(0).bg(t.surface).text_size(13).text_color(t.foreground)
      .track_focus(this.handle)
      .on_size_change((size, cx) => { this.width = size.width; cx.notify(); })
      .on_key_down((e, cx) => {
        // "/" jumps to search only on the sandbox list, where search is the only text field
        // (elsewhere it would swallow slashes typed into paths and hosts).
        if (e.key === "/" && !this.searchFocused && this.section === "sandboxes" && !this.form && !this.gitPage) { this.search.focus(); cx.stop_propagation(); }
        else if (e.key === "escape") {
          if (this.form) { this.releaseForm(); cx.notify(); cx.stop_propagation(); }
          else if (this.gitPage) { this.releaseGitPage(); cx.notify(); cx.stop_propagation(); }
          else if (this.query) { this.search.set_value(""); this.query = ""; cx.notify(); cx.stop_propagation(); }
          else if (p.overlay) closeOverlay(p.overlay);
        }
      })
      .children([
        this.renderHeader(t, rows, cx, p),
        this.section === "sandboxes" && !this.form && !this.gitPage ? this.renderToolbar(t, narrow) : null,
        this.renderBanners(t, cx),
        this.renderSection(t, rows, stale, narrow, cx),
        this.renderFooter(t),
      ].filter(Boolean));
  }

  /** The sections: Sandboxes, Network, Secrets, MCP, Skills, Settings & diagnostics (those this build has). */
  sections() {
    return SECTIONS.filter(x => typeof this[x.render] === "function").map(x => ({ ...x, count: x.count?.(this) || null }));
  }

  renderHeader(t, rows, cx, p) {
    const s = summarize(rows);
    const counts = this.sandboxes ? `${s.total} sandbox${s.total === 1 ? "" : "es"} · ${s.running} running · ${s.inHerdr} in Herdr${s.attention ? ` · ${s.attention} need attention` : ""}` : "";
    const select = (id, cx) => { this.section = id; this.onSection?.(id, cx); cx.notify(); };
    return v_flex().id("header").flex_none().border_b_1().border_color(t.border)
      .child(h_flex().items_center().gap(10).px(14).h(42)
        .child(div().text_size(15).font_semibold().child("Docker Sandboxes"))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(counts))
        .children([this.refreshing ? spinner(t) : null].filter(Boolean))
        .child(button(t, "refresh", "Refresh", (_e, cx) => { cx.spawn(async cx => this.refresh(cx)); this.onSection?.(this.section, cx); }, { kind: "ghost", a11y: "Refresh" }))
        .children([p.overlay ? button(t, "close", "Close", () => closeOverlay(p.overlay), { kind: "ghost", a11y: "Close Docker Sandboxes" }) : null].filter(Boolean)))
      .child(h_flex().px(10).pb(6).child(tabs(t, "sections", this.sections(), this.section, select)));
  }

  renderSection(t, rows, stale, narrow, cx) {
    if (this.section === "sandboxes") return this.form ? this.renderForm(t, cx) : this.gitPage ? this.renderGitPage(t) : this.renderList(t, rows, stale, narrow, cx);
    const sec = SECTIONS.find(x => x.id === this.section);
    return sec && typeof this[sec.render] === "function" ? this[sec.render](t, rows, stale, cx) : this.renderList(t, rows, stale, narrow, cx);
  }

  renderFooter(t) {
    const parts = [this.lastRefresh ? `Updated ${ago(Date.now() - this.lastRefresh)}` : null,
      this.versions.sbxClient ? `sbx ${this.versions.sbxClient}` : null, this.versions.hc ? `Herdr Core ${this.versions.hc}` : null,
      `docker-sbx ${VERSION}${this.build?.buildId ? ` (${String(this.build.buildId).slice(0, 8)})` : " (dev)"}`].filter(Boolean);
    return h_flex().id("footer").flex_none().h(28).px(14).items_center().gap(8).border_t_1().border_color(t.border).text_size(11).text_color(t.dim)
      .child(div().flex_1().min_w(0).truncate().child(parts.join(" · ")))
      .children([Object.keys(this.ops).length ? div().flex_none().child("Keep this panel open until the action finishes") : null].filter(Boolean));
  }

  // ---- the confirmation dialog copy ---------------------------------------------------

  initConfirm(p, cx) {
    this.answered = false;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  answer(yes) {
    if (this.answered) return;
    this.answered = true;
    const p = props();
    run(`${MOD}.answer-${p.confirm.id}-${yes ? "yes" : "no"}`);
    closeOverlay(p.overlay);
  }

  async close() {
    // Esc or a click elsewhere closes the dialog: that's a "no".
    const p = props() ?? {};
    if (p.part === "approval" || p.part === "approval-place") return this.popupClosed(p);
    if (p.confirm && !this.answered) { this.answered = true; run(`${MOD}.answer-${p.confirm.id}-no`); }
  }

  renderConfirm(p, cx) {
    const t = theme();
    const c = p.confirm;
    return v_flex().id("confirm").track_focus(this.handle).role("alert_dialog").accessibility_label(c.title)
      .on_key_down((e, cx) => {
        if (e.key === "enter") this.answer(true);
        else if (e.key === "escape") this.answer(false);
        else return;
        cx.stop_propagation();
      })
      .size_full().min_h(0).p(18).gap(12).rounded(8).bg(t.popover).text_size(13)
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child(c.title)).child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(v_flex().flex_1().min_h(0).gap(8).overflow_y_scrollbar().text_color(t.muted).children(String(c.detail ?? "").split("\n\n").map((para, i) => div().id(`para-${i}`).child(para))))
      .child(h_flex().justify_end().gap(8)
        .child(button(t, "no", "Cancel", () => this.answer(false)))
        .child(button(t, "yes", c.confirmLabel ?? "Confirm", () => this.answer(true), { kind: c.danger ? "danger" : "primary" })));
  }
}

// The section views add their methods to the panel (each file draws one section; state stays here).
for (const V of [SandboxesView, CreateView, SettingsView, DiagnosticsView, NetworkView, SecretsView, McpView, SkillsView, ButtonView, PopupView, PortsView, AgentsView, GitView]) {
  for (const k of Object.getOwnPropertyNames(V.prototype)) if (k !== "constructor") DockerSandboxes.prototype[k] = V.prototype[k];
}
