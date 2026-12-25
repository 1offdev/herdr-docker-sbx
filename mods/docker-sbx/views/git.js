// GitHub access and git settings of one sandbox: a block in its details, and a page to change them.
// Mixed into the panel (see main.js); decisions live in lib/git.js.
//
// The panel never holds a token. sbx gets it from this computer's gh, from a prompt in a terminal, or
// from a vault; what is read from inside a sandbox is redacted before it is kept (parseGit).
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState } from "gpui-base";
import { closeOverlay, exec, home, props, run } from "herdr";
import {
  checkIdentity, checkSetting, COMMON_SETTINGS, describeSetup, DOCKER_GH_STANDIN, gitArgv, githubHosts, hostAccess, identityOf, knownStandins, ownSecret,
  parseGhAccounts, parseGit, parseGitResult, planAccess, projectRemotes, SCOPE_LABEL, setSettingArgv, settingText, tokenLines, unsetSettingArgv,
} from "../lib/git.js";
import { cleanSecretOutput, parseSecrets, removeSecretArgv } from "../lib/secrets.js";
import { checkArgv, parseCheck } from "../lib/policy.js";
import { noteRequest } from "../lib/external.js";
import { safeFolder, TIMEOUTS } from "../lib/platform.js";
import { cleanForDisplay, safeText } from "../lib/redact.js";
import { button, card, checkbox, chip, dot, field, spinner, statusLine, textInput } from "../ui.js";

const SETUP_MS = 100_000, WATCH_MS = 600_000, WATCH_EVERY_MS = 4_000, SHOWN_IN_ROW = 8;
// The panel closes while a token is typed in a terminal; the setup goes on when it opens again.
let PENDING = null; // { name, host, scope, ssh, network, had, at }
export const pendingGit = () => (PENDING && Date.now() - PENDING.at < WATCH_MS ? PENDING : (PENDING = null));
const failText = r => cleanSecretOutput(cleanForDisplay(r.stderr || r.stdout, 400)).split("\n").filter(l => !/no keychain detected/i.test(l)).join(" ") || `exit ${r.code}`;

export class GitView {
  // ---- reading ----------------------------------------------------------------------------

  gitOf(name) { return ((this.gits ??= {})[name] ??= { ticket: 0, at: 0, lifecycle: null, loading: false, error: null, git: null, secrets: null, allowed: {}, refused: {} }); }
  gitRow(name) { return this.currentRows().find(r => r.name === name) ?? null; }
  gitFolder(row) { return safeFolder(row?.folder, "linux") || "/"; }

  /** sbx exec for a change or test. It starts a stopped sandbox: that start is ours, not an outside change. */
  gitExec(name, argv, timeout) {
    this.requests = noteRequest(this.requests, name, "start", Date.now());
    return this.sbx(argv, timeout);
  }

  async readSecretList() {
    const r = await this.sbx(["--no-input", "secret", "ls", "--json"], TIMEOUTS.list);
    if (r.code !== 0) throw new Error(`sbx secret ls failed: ${failText(r)}`);
    return parseSecrets(r.stdout).secrets;
  }

  /** true, false, or null when sbx can't say. */
  async hostAllowed(name, host) {
    try { const r = await this.sbx(checkArgv(`${host}:443`, name), TIMEOUTS.list); return parseCheck(r.stdout).target ? parseCheck(r.stdout).allowed : null; }
    catch { return null; }
  }

  /** start: read even if that starts the sandbox (asked for, or a change just did). */
  async loadGit(cx, name, { start = false } = {}) {
    const g = this.gitOf(name), ticket = ++g.ticket;
    g.loading = true; g.stale = false; cx.notify();
    const row = this.gitRow(name), run = start || row?.lifecycle === "running";
    // A stopped sandbox keeps what was last read: nothing changes inside while it's stopped.
    const next = { error: null, git: run ? null : g.git, secrets: g.secrets, allowed: {} };
    try {
      next.secrets = await this.readSecretList();
      // Never on its own for a stopped sandbox: sbx exec would start it.
      if (run) {
        const standins = knownStandins(next.secrets);
        const argv = gitArgv(name, "probe", this.gitFolder(row), [...standins.keys()]);
        const r = start ? await this.gitExec(name, argv, SETUP_MS) : await this.sbx(argv, TIMEOUTS.info);
        const git = parseGit(r.stdout, standins);
        if (r.code === 0 && git.complete) next.git = git;
        else next.error = `Couldn't read the git settings inside ${name}${r.code ? ` (exit ${r.code})` : ""}.`;
      }
      const hosts = githubHosts({ secrets: next.secrets, sandbox: name, git: next.git });
      const allowed = await Promise.all(hosts.map(h => this.hostAllowed(name, h)));
      hosts.forEach((h, i) => { next.allowed[h] = allowed[i]; });
    } catch (e) { next.error = cleanForDisplay(String(e?.message ?? e), 200); }
    if (g.ticket !== ticket) return; // a newer read is under way
    Object.assign(g, next, { loading: false, at: Date.now(), lifecycle: row?.lifecycle ?? null });
    cx.notify();
  }

  gitHosts(name) {
    const g = this.gitOf(name);
    return githubHosts({ secrets: g.secrets ?? [], sandbox: name, git: g.git }).map(host => hostAccess({ host, sandbox: name, secrets: g.secrets ?? [], git: g.git, allowed: g.allowed[host] ?? null, refused: !!g.refused[host] }));
  }

  /** This computer's side, once per panel: gh accounts (names only) and the git identity. */
  loadHostGit(cx) {
    if (this.hostGit) return;
    const h = this.hostGit = { loading: true, accounts: [], ghMissing: false, name: null, email: null };
    cx.spawn(async cx => {
      const get = async key => { try { const r = await exec(this.tool("git"), ["config", "--global", "--get", key], { timeout: TIMEOUTS.list }); return r.code === 0 ? cleanForDisplay(r.stdout, 254).trim() || null : null; } catch { return null; } };
      const accounts = async () => {
        try {
          let r = await exec(this.tool("gh"), ["auth", "status", "--json", "hosts"], { timeout: TIMEOUTS.info });
          if (r.code !== 0 && /unknown flag/.test(r.stderr)) r = await exec(this.tool("gh"), ["auth", "status"], { timeout: TIMEOUTS.info });
          return parseGhAccounts(r.stdout, r.stderr);
        } catch { h.ghMissing = true; return []; }
      };
      [h.name, h.email, h.accounts] = await Promise.all([get("user.name"), get("user.email"), accounts()]);
      h.loading = false;
      cx.notify();
    });
  }

  /** 1-second tick from main.js: read an opened row once, and go on after a token was typed. */
  gitTick(cx) {
    if (this.section !== "sandboxes" || this.form || !this.sandboxes) return;
    const name = this.gitPage?.name ?? this.expanded ?? null, row = name ? this.gitRow(name) : null;
    // Read when a row is opened and when it starts or stops, not on a timer: each read is an
    // sbx exec, which would keep an idle sandbox awake.
    if (name !== this.gitShown) { this.gitShown = name; if (name) this.gitOf(name).stale = true; }
    if (row && !this.ops[name] && !this.gitPage?.busy) {
      const g = this.gitOf(name);
      if (!g.loading && (!g.at || g.stale || g.lifecycle !== row.lifecycle)) cx.spawn(async cx => this.loadGit(cx, name));
    }
    const p = pendingGit(), page = this.gitPage;
    if (!p || p.had || page?.name !== p.name || page.busy || Date.now() - (p.lastCheck ?? 0) < WATCH_EVERY_MS) return;
    p.lastCheck = Date.now();
    cx.spawn(async cx => {
      const secrets = await this.readSecretList().catch(() => null);
      if (secrets && PENDING === p && ownSecret(secrets, p.host, p.scope, p.name)) this.finishPending(cx);
    });
  }

  // ---- GitHub access ----------------------------------------------------------------------

  /** What setting up access would do, from sbx's current state. o: planAccess()'s request. */
  async prepareAccess(o) {
    const secrets = await this.readSecretList();
    const allowed = await this.hostAllowed(o.sandbox, o.host);
    return planAccess({ ...o, gh: this.tool("gh"), platform: this.hostPlatform() }, { secrets, allowed, validSandbox: n => (this.sandboxes ?? []).some(s => s.name === n) });
  }

  /** Stores the token's source, then the rest. → { ok, level, lines } */
  async applyAccess(name, plan, { ssh, say }) {
    say(`Setting up the token for ${plan.host}…`);
    const r = await this.sbx(plan.secret, SETUP_MS);
    if (r.code !== 0) {
      const text = failText(r);
      return { ok: false, level: "error", lines: [/verify command failed/.test(text) ? `sbx couldn't get a token from this computer's GitHub CLI for ${plan.host}. Run gh auth login --hostname ${plan.host} in a terminal, then try again. Nothing was changed.` : `sbx didn't store the token: ${text}`] };
    }
    return this.finishAccess(name, plan.host, plan.scope, { ssh, say, network: !!plan.network });
  }

  /**
   * Network rule, git and gh inside, and a sign-in test. Safe to repeat.
   * network: the person confirmed the allow rule; without that a blocked host stays blocked.
   */
  async finishAccess(name, host, scope, { ssh = "auto", say, network = false }) {
    const folder = this.gitFolder(this.gitRow(name));
    const notes = [];
    if (await this.hostAllowed(name, host) === false) {
      if (!network) return { ok: false, level: "error", lines: [`The token is stored, but the network rules block ${host} for ${name}. Use Finish setup under Git and GitHub to allow it.`] };
      say(`Allowing ${host}:443 for ${name}…`);
      const plan = planAccess({ host, sandbox: name, scope, source: "prompt" }, { allowed: false });
      const r = plan.network ? await this.sbx(plan.network, TIMEOUTS.info) : null;
      if (!r || r.code !== 0) return { ok: false, level: "error", lines: [`The token is stored, but sbx refused the network rule for ${host}: ${r ? failText(r) : plan.errors.join(" ")}`] };
      notes.push(`${name} may now connect to ${host}:443.`);
    }
    const secrets = await this.readSecretList();
    const own = ownSecret(secrets, host, scope, name) ?? ownSecret(secrets, host, "global", name);
    const standin = host === "github.com" ? DOCKER_GH_STANDIN : own?.placeholder;
    if (!own || !standin) return { ok: false, level: "error", lines: [`sbx doesn't list a token for ${host} yet.`] };
    say(`Setting up git and gh inside ${name}…`);
    const s = await this.gitExec(name, gitArgv(name, "setup", folder, [host, standin, ssh === "auto" ? "auto" : ssh ? "1" : "0"]), SETUP_MS);
    const setup = parseGitResult(s.stdout);
    if (s.code !== 0 || !setup.complete) return { ok: false, level: "error", lines: [`The token is stored, but the setup inside ${name} didn't finish${s.code ? ` (exit ${s.code})` : ""}.`] };
    say(`Signing in to ${host} from ${name}…`);
    const x = await this.gitExec(name, gitArgv(name, "test", folder, [host, standin]), SETUP_MS);
    const d = this.testResult(name, host, setup, parseGitResult(x.stdout));
    return { ...d, lines: [...d.lines, ...notes] };
  }

  /** The test's answer in words; a refusal also stays on the host's line until a later test or setup. */
  testResult(name, host, setup, t) {
    this.gitOf(name).refused[host] = t["test.api"] === "401";
    return describeSetup(host, setup, t, name);
  }

  /** Runs one change on the page: spinner, result, fresh settings. */
  gitRun(cx, work) {
    const p = this.gitPage;
    if (!p || p.busy) return;
    cx.spawn(async cx => {
      const say = text => { p.busy = text; cx.notify(); };
      p.result = null;
      let res;
      try { res = await work(say, cx); } catch (e) { res = { ok: false, level: "error", lines: [cleanForDisplay(String(e?.message ?? e), 300)] }; }
      if (res) {
        if (!res.ok) this.errors.push({ at: Date.now(), text: `git ${p.name}: ${cleanForDisplay(res.lines.join(" "), 300)}` });
        p.result = res;
        say("Reading the settings…");
        await this.loadGit(cx, p.name, { start: true });
      }
      p.busy = null;
      cx.notify();
    });
  }

  /** The access form as planAccess() takes it. */
  accessRequest() {
    const p = this.gitPage, accounts = this.hostGit?.accounts ?? [];
    const a = accounts.find(x => `${x.host}|${x.user}` === p.pick);
    const host = a ? a.host : p.inputs.host.value().trim();
    const several = a && accounts.filter(x => x.host === a.host).length > 1;
    const source = a ? p.source : p.source === "gh" ? "prompt" : p.source;
    return { host, user: several ? a.user : null, source, ref: p.inputs.ref.value(), scope: p.scope, sandbox: p.name };
  }

  startAccess(cx) {
    const p = this.gitPage;
    this.gitRun(cx, async say => {
      say("Checking…");
      const o = this.accessRequest();
      const plan = await this.prepareAccess(o);
      if (plan.errors.length) return { ok: false, level: "error", lines: plan.errors };
      const ssh = p.ssh ?? "auto";
      const yes = await this.confirm({ title: `Give ${plan.scope === "global" ? "every sandbox" : p.name} access to ${plan.host}?`, detail: plan.summary.join("\n\n"), confirmLabel: plan.terminal ? "Open terminal" : "Set up" });
      if (!yes) return null;
      if (!plan.terminal) return this.applyAccess(p.name, plan, { ssh, say });
      PENDING = { name: p.name, host: plan.host, scope: plan.scope, ssh, network: !!plan.network, had: plan.replaces, at: Date.now(), lastCheck: Date.now() };
      run("space.new", { machine: "", name: `GitHub token for ${plan.host}`, argv: [this.tool("sbx"), ...plan.secret] });
      const overlay = props()?.overlay;
      if (overlay) closeOverlay(overlay); // sbx's prompt needs the keyboard
      return null;
    });
  }

  finishPending(cx) {
    const p = pendingGit();
    if (!p) return;
    this.gitRun(cx, async say => { PENDING = null; return this.finishAccess(p.name, p.host, p.scope, { ssh: p.ssh, say, network: p.network }); });
  }

  finishHost(cx, a) {
    const p = this.gitPage, scope = a.secrets.some(s => s.scope === "sandbox") ? "sandbox" : "global";
    this.gitRun(cx, async say => {
      const does = [a.needs.includes("network") ? `Network: ${p.name} may connect to ${a.host}:443 (blocked now).` : null, a.host === "github.com" ? null : `Inside ${p.name}: git and gh are signed in to ${a.host} with Docker's stand-in.`].filter(Boolean);
      if (!(await this.confirm({ title: `Finish the setup for ${a.host}?`, detail: does.join("\n\n"), confirmLabel: "Finish setup" }))) return null;
      return this.finishAccess(p.name, a.host, scope, { ssh: "auto", say, network: a.needs.includes("network") });
    });
  }

  testHost(cx, a) {
    const p = this.gitPage;
    this.gitRun(cx, async say => {
      say(`Signing in to ${a.host} from ${p.name}…`);
      const x = await this.gitExec(p.name, gitArgv(p.name, "test", this.gitFolder(this.gitRow(p.name)), [a.host, a.host === "github.com" ? DOCKER_GH_STANDIN : a.standin]), SETUP_MS);
      const t = parseGitResult(x.stdout);
      return t.complete ? this.testResult(p.name, a.host, null, t) : { ok: false, level: "error", lines: [`The test didn't finish${x.code ? ` (exit ${x.code})` : ""}.`] };
    });
  }

  removeHost(cx, a) {
    const p = this.gitPage, own = ownSecret(a.secrets, a.host, "sandbox", p.name);
    this.gitRun(cx, async say => {
      const yes = await this.confirm({
        title: `Remove ${p.name}'s access to ${a.host}?`, confirmLabel: "Remove access", danger: true,
        detail: [own ? `Docker Sandboxes forgets this sandbox's token for ${a.host}. Your sign-in on this computer and the token itself stay valid.` : null, `Inside ${p.name}, the sign-in for ${a.host} is taken out of git${a.host === "github.com" ? "" : " and gh"}.`,
          a.secrets.some(s => s.scope !== "sandbox") ? "A token for every sandbox stays stored: remove it under Secrets." : null, "The network rule stays: change it under Network."].filter(Boolean).join("\n\n"),
      });
      if (!yes) return null;
      say("Removing…");
      delete this.gitOf(p.name).refused[a.host];
      if (own) { const r = await this.sbx(removeSecretArgv(own), TIMEOUTS.info); if (r.code !== 0) return { ok: false, level: "error", lines: [`sbx didn't remove the token: ${failText(r)}`] }; }
      const x = await this.gitExec(p.name, gitArgv(p.name, "remove", this.gitFolder(this.gitRow(p.name)), [a.host]), TIMEOUTS.info);
      return parseGitResult(x.stdout).complete ? { ok: true, level: "success", lines: [`Removed ${p.name}'s access to ${a.host}.`] } : { ok: false, level: "warning", lines: [`The token was removed, but the settings inside ${p.name} couldn't be changed.`] };
    });
  }

  // ---- git settings -----------------------------------------------------------------------

  /** user.name and user.email inside a sandbox. → { ok, level, lines } */
  async applyIdentity(name, user, email) {
    const bad = checkIdentity(user, email);
    if (bad) return { ok: false, level: "error", lines: [bad] };
    for (const [k, v] of [["user.name", user], ["user.email", email]]) {
      const r = await this.gitExec(name, setSettingArgv(name, k, v), TIMEOUTS.info);
      if (r.code !== 0) return { ok: false, level: "error", lines: [`git refused ${k}: ${failText(r)}`] };
    }
    return { ok: true, level: "success", lines: [`Commits made in ${name} now use ${user.trim()} <${email.trim()}>.`] };
  }

  saveIdentity(cx) {
    const p = this.gitPage;
    this.gitRun(cx, async say => {
      say("Saving…");
      const res = await this.applyIdentity(p.name, p.inputs.user.value(), p.inputs.email.value());
      const id = identityOf(this.gitOf(p.name).git);
      if (res.ok && (id.name?.project || id.email?.project)) { res.level = "warning"; res.lines.push("The project's own .git/config sets a different name or email, and git prefers that one there."); }
      return res;
    });
  }

  saveSetting(cx) {
    const p = this.gitPage;
    this.gitRun(cx, async say => {
      const key = p.inputs.key.value().trim(), value = p.inputs.value.value().trim(), git = this.gitOf(p.name).git;
      const bad = checkSetting(key, value, git);
      if (bad) return { ok: false, level: "error", lines: [bad] };
      say("Saving…");
      const r = await this.gitExec(p.name, setSettingArgv(p.name, key, value, git), TIMEOUTS.info);
      if (r.code !== 0) return { ok: false, level: "error", lines: [`git refused it: ${failText(r)}`] };
      p.inputs.key.set_value(""); p.inputs.value.set_value("");
      return { ok: true, level: "success", lines: [`Set ${key} to ${value} in ${p.name}.`] };
    });
  }

  removeSetting(cx, e) {
    const p = this.gitPage;
    this.gitRun(cx, async say => {
      say("Removing…");
      const r = await this.gitExec(p.name, unsetSettingArgv(p.name, e.key), TIMEOUTS.info);
      return r.code === 0 ? { ok: true, level: "success", lines: [`Removed ${e.key} (it was ${settingText(e)}).`] } : { ok: false, level: "error", lines: [`git refused it: ${failText(r)}`] };
    });
  }

  // ---- New sandbox and Duplicate ------------------------------------------------------------

  /** The form's GitHub and identity choices → { errors, plan, identity, lines }; changes nothing. */
  async planFormGit(f, name) {
    const h = this.hostGit ?? {}, out = { errors: [], plan: null, identity: null, lines: [] };
    const a = (h.accounts ?? []).find(x => `${x.host}|${x.user}` === f.gitPick);
    if (a) {
      const several = h.accounts.filter(x => x.host === a.host).length > 1;
      const secrets = await this.readSecretList();
      // The sandbox doesn't exist yet, so this asks about the rules for every sandbox.
      const allowed = await this.hostAllowed(null, a.host);
      const plan = planAccess({ host: a.host, user: several ? a.user : null, source: "gh", scope: "sandbox", sandbox: name, gh: this.tool("gh"), platform: this.hostPlatform() }, { secrets, allowed });
      if (plan.errors.length) { out.errors = plan.errors; return out; }
      out.plan = plan;
      out.lines.push(`GitHub access to ${plan.host}, set up after creating:`, ...plan.summary.map(l => `• ${l}`));
    }
    if (f.gitIdentity && h.name && h.email) {
      const bad = checkIdentity(h.name, h.email);
      if (bad) { out.errors = [bad]; return out; }
      out.identity = { name: h.name, email: h.email };
      out.lines.push(`Commits made in it use ${h.name} <${h.email}>.`);
    }
    return out;
  }

  /** After creating: the same steps as on the sandbox's own page. → { level, text, lines }; text: the main points. */
  async applyFormGit(name, g, say) {
    const lines = [], main = [];
    let level = "success";
    const step = async work => {
      let r;
      try { r = await work(); } catch (e) { r = { ok: false, level: "error", lines: [cleanForDisplay(String(e?.message ?? e), 300)] }; }
      lines.push(...r.lines);
      main.push(r.lines[0], ...(r.warnings ?? []).filter(w => w !== r.lines[0]));
      if (r.level !== "success") level = "warning"; // the sandbox itself was created
    };
    if (g.identity) await step(() => this.applyIdentity(name, g.identity.name, g.identity.email));
    if (g.plan) await step(() => this.applyAccess(name, g.plan, { ssh: "auto", say }));
    this.gitOf(name).stale = true;
    return { level, lines, text: main.join(" ") };
  }

  renderFormGit(t, f, error) {
    const h = this.hostGit ?? { loading: true, accounts: [] };
    const picks = [{ id: null, label: "None" }, ...h.accounts.map(a => ({ id: `${a.host}|${a.user}`, label: `${a.host} (${a.user})` }))];
    return field(t, "f-git", "Git and GitHub", v_flex().gap(4)
      .child(h_flex().gap(4).flex_wrap().children(picks.map((x, n) => chip(t, `f-git-${x.id ?? "none"}`, x.label, (f.gitPick ?? null) === x.id, (_e, cx) => { f.gitPick = x.id; cx.notify(); }, { position: n + 1, size: picks.length }))).children(h.loading ? [spinner(t)] : []))
      .children([h.name && h.email ? checkbox(t, "f-git-id", !!f.gitIdentity, (on, cx) => { f.gitIdentity = on; cx.notify(); }, `Commit as ${cleanForDisplay(h.name, 80)} <${cleanForDisplay(h.email, 120)}> (this computer's git identity)`) : null].filter(Boolean)),
    { error, hint: "Optional. Gives this sandbox access to a GitHub server this computer's GitHub CLI (gh) is signed in to. The sandbox gets a stand-in, never the token. Other servers and git settings: Git and GitHub… in the sandbox's details." });
  }

  // ---- the page ---------------------------------------------------------------------------

  openGitPage(cx, name) {
    this.releaseForm();
    this.releaseGitPage();
    const mk = (placeholder, value = "") => { const s = InputState.new({ placeholder, value }); s.on("change", (_e, cx) => cx.notify()); return s; };
    this.gitPage = {
      name, pick: null, source: "gh", scope: "sandbox", ssh: null, busy: null, result: null, showRoutine: false,
      inputs: { host: mk("github.example.com"), ref: mk("op://vault/item/field"), user: mk("Name"), email: mk("you@example.com"), key: mk("section.name"), value: mk("value") },
    };
    this.section = "sandboxes";
    if (!cx) return;
    this.loadHostGit(cx);
    cx.spawn(async cx => this.loadGit(cx, name));
    cx.notify();
  }

  releaseGitPage() {
    if (!this.gitPage) return;
    for (const s of Object.values(this.gitPage.inputs)) s.release?.();
    this.gitPage = null;
  }

  /** In a sandbox's details: what git and GitHub are set to, read-only. */
  renderGitSummary(t, r) {
    const g = this.gitOf(r.name), rows = [];
    const line = (k, v) => h_flex().gap(8).text_size(12).items_start().child(div().w(120).flex_none().text_color(t.dim).child(k)).child(v_flex().flex_1().min_w(0).gap(2).children(v));
    const color = l => (l === "success" ? t.ansi2 : l === "warning" || l === "error" ? t.working : t.dim);
    if (!g.at) return line("GitHub and git", [h_flex().gap(6).items_center().text_color(t.muted).child(spinner(t)).child("Reading…")]);
    rows.push(line("GitHub", [
      ...this.gitHosts(r.name).map(a => h_flex().id(`git-h-${r.name}-${a.host}`).gap(6).items_start().child(div().mt(5).child(dot(color(a.level)))).child(div().flex_1().min_w(0).child(`${a.host}: ${a.title}`))),
      ...tokenLines(g.git).filter(x => x.level === "warning").map((x, i) => statusLine(t, `git-tok-${r.name}-${i}`, "warning", x.text)),
    ]));
    if (g.git) {
      const id = identityOf(g.git), es = g.git.entries.filter(e => !e.routine && !/^user\.(name|email)$/i.test(e.key) && !(e.value === "" && /\.helper$/i.test(e.key)));
      rows.push(line("Commits as", [div().child(id.name && id.email ? `${id.name.value} <${id.email.value}>` : id.name || id.email ? `${id.name?.value ?? "no name"}, ${id.email?.value ?? "no email"}: git needs both` : "not set: git can't commit until it has a name and an email")]));
      rows.push(line("git settings", es.length ? [...es.slice(0, SHOWN_IN_ROW).map((e, i) => div().id(`git-e-${r.name}-${i}`).truncate().font_family("monospace").text_size(11).child(cleanForDisplay(`${e.key} = ${settingText(e)}`, 200))),
        ...(es.length > SHOWN_IN_ROW ? [div().text_color(t.dim).child(`and ${es.length - SHOWN_IN_ROW} more`)] : [])] : [div().text_color(t.dim).child("nothing beyond the defaults")]));
    } else rows.push(line("git settings", [div().text_color(t.dim).child(g.error ?? (r.lifecycle === "running" ? "not read" : "shown while the sandbox is running"))]));
    return v_flex().gap(3).children(rows);
  }

  renderGitPage(t) {
    const p = this.gitPage, g = this.gitOf(p.name), row = this.gitRow(p.name), stopped = row?.lifecycle === "stopped", ready = stopped || row?.lifecycle === "running", off = !!p.busy;
    // Title, progress and result stay in view; the cards scroll.
    const head = v_flex().flex_none().px(14).pt(12).gap(10), body = v_flex().id("git-page").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(10).gap(10);
    const page = () => v_flex().flex_1().min_h(0).child(head).child(body);
    head.child(h_flex().items_center().gap(8)
      .child(div().flex_1().min_w(0).truncate().text_size(14).font_semibold().child(`Git and GitHub: ${p.name}`))
      .child(button(t, "git-reload", "Reload", (_e, cx) => cx.spawn(async cx => this.loadGit(cx, p.name)), { kind: "ghost", disabled: off || g.loading }))
      .child(button(t, "git-back", "Back", (_e, cx) => { this.releaseGitPage(); cx.notify(); }, { a11y: "Back to the sandboxes" })));
    if (!row) { head.child(statusLine(t, "git-gone", "warning", `${p.name} isn't listed any more.`)); return page(); }
    if (p.busy) head.child(h_flex().id("git-busy").gap(6).items_center().text_size(12).text_color(t.muted).role("status").child(spinner(t)).child(p.busy));
    if (p.result) head.child(v_flex().id("git-result").gap(3).p(10).rounded(8).bg(t.raised).border_1().border_color(t.border).children(p.result.lines.map((l, i) => statusLine(t, `git-res-${i}`, i ? "info" : p.result.level, safeText(l, { home: home(), max: 500 })))));
    const pend = pendingGit();
    if (pend?.name === p.name && !p.busy) head.child(h_flex().id("git-pend").gap(8).items_center()
      .child(div().flex_1().min_w(0).child(statusLine(t, "git-pend-t", "info", pend.had ? `When you've typed the new token for ${pend.host} in the terminal, finish the setup here.` : `Waiting for the token for ${pend.host} from the terminal. The rest is set up as soon as sbx has it.`)))
      .child(button(t, "git-pend-finish", "Finish setup", (_e, cx) => this.finishPending(cx), { disabled: !ready }))
      .child(button(t, "git-pend-stop", "Stop waiting", (_e, cx) => { PENDING = null; cx.notify(); }, { kind: "ghost" })));
    if (stopped && !p.busy) head.child(h_flex().gap(8).items_center()
      .child(div().flex_1().min_w(0).child(statusLine(t, "git-stopped", "info", g.git ? `${p.name} is stopped. These are its settings as last read. A change or test here starts it.` : `${p.name} is stopped. Reading its git settings, or changing anything here, starts it.`)))
      .children([g.git ? null : button(t, "git-start", "Start and read", (_e, cx) => this.gitRun(cx, async say => { say(`Starting ${p.name}…`); await this.loadGit(cx, p.name, { start: true }); return null; }), { a11y: `Start ${p.name} and read its git settings` })].filter(Boolean)));
    else if (!ready && !p.busy) head.child(statusLine(t, "git-notready", "info", `${p.name} is ${row.lifecycle}. Its git settings can't be read or changed now.`));
    if (g.error) head.child(statusLine(t, "git-err", "error", safeText(g.error, { home: home(), max: 400 })));
    if (!g.at) { body.child(h_flex().gap(6).items_center().text_color(t.muted).child(spinner(t)).child("Reading the settings…")); return page(); }
    body.child(this.renderGitHosts(t, p, g, off || !ready));
    body.child(this.renderGitAccessForm(t, p, g, off || !ready));
    if (g.git) { body.child(this.renderGitIdentity(t, p, g, off || !ready)); body.child(this.renderGitSettings(t, p, g, off || !ready)); }
    return page();
  }

  renderGitHosts(t, p, g, off) {
    return card(t, "git-hosts", "GitHub access now", [
      ...this.gitHosts(p.name).map(a => {
        const own = ownSecret(a.secrets, a.host, "sandbox", p.name);
        return v_flex().id(`git-host-${a.host}`).gap(2).py(4)
          .child(h_flex().gap(6).items_center()
            .child(div().flex_1().min_w(0).child(statusLine(t, `git-hs-${a.host}`, a.level, `${a.host}: ${a.title}`)))
            .children([a.canFinish ? button(t, `git-fin-${a.host}`, "Finish setup…", (_e, cx) => this.finishHost(cx, a), { kind: "primary", disabled: off, a11y: `Finish the setup for ${a.host}` }) : null,
              a.secrets.length && (a.host === "github.com" || a.standin) ? button(t, `git-test-${a.host}`, "Test", (_e, cx) => this.testHost(cx, a), { disabled: off, a11y: `Test signing in to ${a.host}` }) : null,
              own ? button(t, `git-rm-${a.host}`, "Remove…", (_e, cx) => this.removeHost(cx, a), { kind: "ghost", disabled: off, a11y: `Remove access to ${a.host}` }) : null].filter(Boolean)))
          .children(a.lines.map((l, i) => div().id(`git-hl-${a.host}-${i}`).pl(12).text_size(11).text_color(t.dim).child(cleanForDisplay(l, 300))));
      }),
      ...tokenLines(g.git).map((x, i) => statusLine(t, `git-tl-${i}`, x.level, x.text)),
      ...Object.entries(g.git?.env ?? {}).map(([k, v]) => statusLine(t, `git-ev-${k}`, "info", `${k}: ${cleanForDisplay(v, 200)}`)),
    ], { subtitle: "Tokens stay on this computer. The sandbox holds a stand-in, and Docker's proxy swaps in the token only in requests to that server. Token values are never shown here." });
  }

  renderGitAccessForm(t, p, g, off) {
    const h = this.hostGit ?? { accounts: [], loading: true }, i = p.inputs;
    const picks = [...h.accounts.map(a => ({ id: `${a.host}|${a.user}`, label: `${a.host} (${a.user})`, a })), { id: "other", label: "Another server…" }];
    if (!picks.some(x => x.id === p.pick)) p.pick = null;
    const pick = picks.find(x => x.id === p.pick), o = this.accessRequest();
    const sources = [...(pick?.a ? [{ id: "gh", label: "This computer's GitHub CLI" }] : []), { id: "prompt", label: "Type it in a terminal" }, { id: "ref", label: "1Password / AWS reference" }];
    const host = o.host.toLowerCase(), viaSsh = projectRemotes(g.git).some(r => r.ssh && r.host === host);
    const ssh = p.ssh ?? (viaSsh && !g.git?.sshKeys);
    return card(t, "git-add", "Set up access", [
      field(t, "git-pick", "Server", v_flex().gap(4)
        .child(h_flex().gap(4).flex_wrap().children(picks.map((x, n) => chip(t, `git-pick-${x.id}`, x.label, p.pick === x.id, (_e, cx) => { p.pick = x.id; p.source = x.a ? "gh" : "prompt"; p.ssh = null; cx.notify(); }, { position: n + 1, size: picks.length }))).children(h.loading ? [spinner(t)] : []))
        .children([p.pick === "other" ? textInput(t, i.host, { a11y: "Host name of the GitHub server", mono: true }) : null].filter(Boolean)),
      { hint: h.loading ? "Asking this computer's GitHub CLI which servers it's signed in to…" : h.accounts.length ? "Where this computer's GitHub CLI (gh) is signed in, or any GitHub Enterprise Server." : `${h.ghMissing ? "The GitHub CLI (gh) wasn't found on this computer." : "This computer's GitHub CLI (gh) isn't signed in anywhere."} Choose Another server… and type a token, or run gh auth login first.` }),
      ...(pick ? [
        field(t, "git-src", "Token from", v_flex().gap(4)
          .child(h_flex().gap(4).flex_wrap().children(sources.map((x, n) => chip(t, `git-src-${x.id}`, x.label, o.source === x.id, (_e, cx) => { p.source = x.id; cx.notify(); }, { position: n + 1, size: sources.length }))))
          .children([o.source === "ref" ? textInput(t, i.ref, { a11y: "1Password or AWS reference", mono: true }) : null].filter(Boolean)),
        { hint: { gh: "sbx asks gh for the token when it needs it, so a new sign-in is picked up within the hour.", prompt: "sbx asks for it without showing it. The panel closes meanwhile; open it again to see the rest being set up.", ref: "sbx reads it with the op or aws command on this computer." }[o.source] }),
        field(t, "git-scope", "For", h_flex().gap(4).child(chip(t, "git-scope-one", `Only ${p.name}`, p.scope === "sandbox", (_e, cx) => { p.scope = "sandbox"; cx.notify(); }, { position: 1, size: 2 })).child(chip(t, "git-scope-all", "Every sandbox", p.scope === "global", (_e, cx) => { p.scope = "global"; cx.notify(); }, { position: 2, size: 2 })),
          { hint: p.scope === "global" ? (host === "github.com" ? "Other sandboxes can use it at once." : "Other sandboxes also need Finish setup on their own page.") : null }),
        field(t, "git-ssh", "Addresses", checkbox(t, "git-ssh-c", ssh, (on, cx) => { p.ssh = on; cx.notify(); }, `Use HTTPS for git@${host || "server"} addresses`), { hint: viaSsh ? "The project's remote uses SSH, which doesn't use this token. This changes only the sandbox, not the project." : "For repositories cloned with SSH addresses. Changes only the sandbox, not the project." }),
        h_flex().gap(8).items_center().child(button(t, "git-setup", "Set up…", (_e, cx) => { p.ssh = ssh; this.startAccess(cx); }, { kind: "primary", disabled: off })),
      ] : []),
    ]);
  }

  renderGitIdentity(t, p, g, off) {
    const id = identityOf(g.git), h = this.hostGit ?? {}, i = p.inputs;
    const now = id.name && id.email ? `Now: ${id.name.value} <${id.email.value}> (${id.name.from === id.email.from ? id.name.from : `name: ${id.name.from}, email: ${id.email.from}`})` : `Now: ${id.name ? `${id.name.value}, no email` : id.email ? `${id.email.value}, no name` : "not set"}. git can't commit without both.`;
    return card(t, "git-identity", "Name on commits", [
      statusLine(t, "git-id-now", id.name && id.email ? "success" : "warning", now),
      field(t, "git-id-name", "Name", textInput(t, i.user, { a11y: "Name on commits" })),
      field(t, "git-id-email", "Email", textInput(t, i.email, { a11y: "Email on commits" }), { hint: "Everyone who can read the commits sees both." }),
      h_flex().gap(8).items_center()
        .child(button(t, "git-id-save", "Save", (_e, cx) => this.saveIdentity(cx), { kind: "primary", disabled: off }))
        .children([h.name && h.email ? button(t, "git-id-host", "Use this computer's", (_e, cx) => { i.user.set_value(h.name); i.email.set_value(h.email); cx.notify(); }, { tooltip: `${h.name} <${h.email}>`, disabled: off }) : null].filter(Boolean)),
    ]);
  }

  renderGitSettings(t, p, g, off) {
    const all = g.git.entries, shown = all.filter(e => p.showRoutine || !e.routine), hidden = all.filter(e => e.routine).length, i = p.inputs;
    const err = i.key.value().trim() && i.value.value().trim() ? checkSetting(i.key.value(), i.value.value(), g.git) : null;
    return card(t, "git-settings", "git settings", [
      ...shown.map((e, n) => h_flex().id(`git-s-${n}`).gap(8).items_start().text_size(11)
        .child(div().w(110).flex_none().text_color(t.dim).child(SCOPE_LABEL[e.scope] ?? e.scope))
        .child(div().flex_1().min_w(0).font_family("monospace").child(cleanForDisplay(`${e.key} = ${settingText(e)}`, 400)))
        .children([e.scope === "global" && !e.routine && !e.standin && !checkSetting(e.key, undefined, g.git) ? button(t, `git-sr-${n}`, "Remove", (_e, cx) => this.removeSetting(cx, e), { kind: "ghost", disabled: off, a11y: `Remove ${e.key}` }) : null].filter(Boolean))),
      ...(hidden ? [h_flex().child(button(t, "git-routine", p.showRoutine ? "Hide settings made by Docker and git init" : `Show ${hidden} settings made by Docker and git init`, (_e, cx) => { p.showRoutine = !p.showRoutine; cx.notify(); }, { kind: "ghost" }))] : []),
      field(t, "git-set", "Change a setting", v_flex().gap(4)
        .child(h_flex().gap(6).items_center().child(div().flex_1().min_w(0).child(textInput(t, i.key, { a11y: "Setting name", mono: true }))).child(div().flex_1().min_w(0).child(textInput(t, i.value, { a11y: "Setting value", mono: true })))
          .child(button(t, "git-set-save", "Set", (_e, cx) => this.saveSetting(cx), { disabled: off || !i.key.value().trim() || !i.value.value().trim() || !!err })))
        .child(h_flex().gap(4).flex_wrap().children(COMMON_SETTINGS.map(c => button(t, `git-c-${c.key}`, `${c.key} ${c.value}`, (_e, cx) => { i.key.set_value(c.key); i.value.set_value(c.value); cx.notify(); }, { kind: "ghost", disabled: off })))),
      { error: err, hint: "Set inside the sandbox for all its projects (git config --global). Your own git settings on this computer don't change." }),
    ], { subtitle: `"Sandbox" is this sandbox only. "Project" comes from the project's own .git/config${g.git.folder ? ", which this computer shares when the folder is mounted" : ""}: change it with git in the project.` });
  }
}
