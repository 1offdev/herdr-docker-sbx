// Skills section. Mixed into the panel (see main.js); decisions live in lib/skills.js.
//
// The store is shared by every sandbox, so each change is confirmed. A repository is previewed
// with git before anything is installed: git fetches it (never checks it out) into the mod's own
// bare cache and the panel lists its SKILL.md files. Update checks compare the commit sbx recorded
// with the repository's current one (git ls-remote); sbx itself has no check-only command.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState } from "gpui-base";
import { appHome, exec, readTextFile } from "herdr";
import * as K from "../lib/skills.js";
import { TIMEOUTS } from "../lib/platform.js";
import { cleanForDisplay, redactText } from "../lib/redact.js";
import { button, card, checkbox, command, field, spinner, statusLine, textInput } from "../ui.js";

const out = r => redactText(cleanForDisplay(r.stderr || r.stdout, 300)).replace(/^(error|fatal):\s*/i, "");
const short = c => (c ? c.slice(0, 7) : "?");

export class SkillsView {
  skState() {
    if (!this.sk) {
      this.sk = {
        list: null, store: null, sources: new Map(), sourcesRead: false, error: null, loading: false, busy: null, result: null,
        checks: {}, checking: false, preview: null, previewing: false, imp: null, importing: false,
        inputs: { repo: InputState.new({ placeholder: "owner/repository or https://… Git URL" }) },
      };
      this.sk.inputs.repo.on("change", (_e, cx) => { this.sk.preview = null; cx.notify(); });
      this.sk.inputs.repo.on("submit", (_e, cx) => this.previewSkills(cx));
    }
    return this.sk;
  }

  // Async work runs in cx.spawn: a click's or render's cx isn't valid after an await.
  enterSkills(cx) { cx.spawn(async cx => this.loadSkills(cx)); }

  git(argv, timeout = TIMEOUTS.info) { return exec(this.tool("git"), argv, { timeout }); }

  async loadSkills(cx) {
    const k = this.skState();
    if (k.loading || this.caps.skills?.available === false) return;
    k.loading = true;
    try {
      cx.notify();
      const r = await this.sbx(["--no-input", "skills", "ls", "--json"], TIMEOUTS.list);
      if (r.code !== 0) k.error = out(r) || `sbx skills ls exited ${r.code}`;
      else {
        const l = K.parseSkillsList(r.stdout);
        k.list = l.skills; k.store = l.store; k.error = null;
        // sbx's own record of where each skill came from (undocumented; read-only).
        let text = null;
        try { text = l.store ? await readTextFile(K.sourcesPath(l.store)) : null; } catch { text = null; }
        k.sources = text ? K.parseSources(text) : new Map(); k.sourcesRead = !!text;
      }
    } catch (e) { k.error = cleanForDisplay(String(e?.message ?? e), 200); }
    finally { k.loading = false; cx.notify(); }
  }

  renderSkills(t, _rows, _stale, cx) {
    const k = this.skState();
    if (!k.list && !k.loading && !k.error) this.enterSkills(cx);
    const body = v_flex().id("skills").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(10).gap(8);
    if (this.caps.skills?.available === false) return body.child(statusLine(t, "sk-na", "warning", this.caps.skills.reason));
    body.child(div().text_size(11).text_color(t.dim).child(`Skills in sbx's store are shared with every sandbox (unless created with --skills off). ${K.REACH_NOTE}`));
    if (k.result) body.child(statusLine(t, "sk-result", k.result.ok ? "success" : k.result.level ?? "error", k.result.text));

    const checkable = (k.list ?? []).filter(n => k.sources.get(n)?.checkable);
    body.child(h_flex().gap(8).items_center()
      .child(div().font_semibold().text_size(13).child(`Installed skills${k.list ? ` (${k.list.length})` : ""}`))
      .child(div().flex_1())
      .children([k.loading || k.checking ? spinner(t) : null].filter(Boolean))
      .children([checkable.length ? button(t, "sk-check", k.checking ? "Checking…" : "Check for updates", (_e, cx) => cx.spawn(async cx => this.checkUpdates(cx)), { kind: "ghost", disabled: k.checking, tooltip: "Compares the commit sbx installed from with the repository's current commit (git ls-remote). It can't tell whether this skill's files changed. Nothing is installed." }) : null].filter(Boolean))
      .child(button(t, "sk-reload", "Reload", (_e, cx) => this.enterSkills(cx), { kind: "ghost" })));
    if (k.error) body.child(statusLine(t, "sk-err", "error", `sbx skills ls failed: ${k.error}`));
    if (!k.list) body.child(h_flex().gap(6).items_center().text_color(t.muted).child(spinner(t)).child("Loading skills…"));
    else if (!k.list.length) body.child(div().text_size(12).text_color(t.muted).child("No skills in sbx's store."));
    else body.children(k.list.map(n => this.renderSkillRow(t, n)));
    if (k.list?.length && !k.sourcesRead) body.child(div().text_size(11).text_color(t.dim).child("Sources unknown: sbx's record of them (sources.json next to the store) couldn't be read, so update checks are off."));

    body.child(this.renderSkillAdd(t, k));
    body.child(this.renderSkillImport(t, k));
    return body;
  }

  renderSkillRow(t, name) {
    const k = this.sk, src = k.sources.get(name), chk = k.checks[name], busy = k.busy === name;
    const status = !src ? "Imported or added before the panel could see its source; sbx can only update skills added from a repository."
      : `From ${src.repository} at ${short(src.commit)}${src.checkable ? "" : " (address not checked: it carries credentials or isn't a form git can check)"}`;
    const chkText = !chk ? null : chk.error ? `Couldn't check: ${chk.error}` : chk.latest === src?.commit ? "Up to date." : `The repository has a newer commit (${short(src?.commit)} → ${short(chk.latest)}); this skill's own files may or may not have changed.`;
    return v_flex().id(`sk-${name}`).gap(2).py(5).border_b_1().border_color(t.border).text_size(12)
      .child(h_flex().gap(8).items_center()
        .child(div().font_semibold().flex_1().min_w(0).truncate().child(name))
        .children([busy ? spinner(t) : null].filter(Boolean))
        .children([src ? button(t, `sk-up-${name}`, chk && !chk.error && chk.latest !== src.commit ? "Update…" : "Update", (_e, cx) => this.updateSkill(cx, name), { kind: "ghost", disabled: busy }) : null].filter(Boolean))
        .child(button(t, `sk-rm-${name}`, "Remove…", (_e, cx) => this.removeSkill(cx, name), { kind: "ghost", disabled: busy })))
      .child(div().text_size(11).text_color(t.dim).child(status))
      .children([chkText ? div().text_size(11).text_color(chk.error ? t.muted : chk.latest === src?.commit ? t.dim : t.foreground).child(chkText) : null].filter(Boolean));
  }

  async checkUpdates(cx) {
    const k = this.skState();
    k.checking = true;
    try {
      cx.notify();
      const seen = new Map(); // one ls-remote per repository
      for (const name of k.list ?? []) {
        const src = k.sources.get(name);
        if (!src?.checkable) continue;
        if (!seen.has(src.gitUrl)) {
          try {
            const r = await this.git(K.lsRemoteArgv(src.gitUrl), TIMEOUTS.info);
            seen.set(src.gitUrl, r.code === 0 ? { latest: K.parseLsRemote(r.stdout) } : { error: out(r) || `git exited ${r.code}` });
          } catch (e) { seen.set(src.gitUrl, { error: /ENOENT|not found/i.test(String(e)) ? "git isn't installed or wasn't found" : cleanForDisplay(String(e?.message ?? e), 120) }); }
        }
        k.checks[name] = seen.get(src.gitUrl);
      }
    } finally { k.checking = false; cx.notify(); }
  }

  // ---- add from a repository -------------------------------------------------------------

  renderSkillAdd(t, k) {
    const c = K.checkRepo(k.inputs.repo.value());
    const typed = !!k.inputs.repo.value().trim();
    const p = k.preview;
    const chosen = p?.skills?.filter(s => p.selected.has(s.name)) ?? [];
    const replacing = chosen.filter(s => (k.list ?? []).includes(s.name));
    return card(t, "sk-add", "Add skills from a repository", [
      field(t, "sk-repo", "Repository", textInput(t, k.inputs.repo, { a11y: "Git URL or GitHub owner/repository", mono: true }), { hint: "Public or reachable with your Git credentials. Nothing is installed until you choose." }),
      ...(typed && c.errors.length ? c.errors.map((e, i) => statusLine(t, `sk-re${i}`, "error", e)) : []),
      h_flex().gap(8).items_center()
        .child(button(t, "sk-preview", k.previewing ? "Reading…" : "Preview", (_e, cx) => this.previewSkills(cx), { kind: "primary", disabled: !typed || !!c.errors.length || k.previewing }))
        .children([k.previewing ? spinner(t) : null].filter(Boolean)),
      ...(p?.error ? [statusLine(t, "sk-perr", "error", p.error)] : []),
      ...(p?.skills ? [
        h_flex().gap(6).items_center()
          .child(div().flex_1().text_size(11).text_color(t.dim).child(`${p.skills.length} skill${p.skills.length === 1 ? "" : "s"} at ${short(p.head)} (read with git on this computer; nothing was installed).`))
          .children(p.skills.length > 1 ? [
            button(t, "sk-pick-all", "All", (_e, cx) => { p.selected = new Set(p.skills.map(s => s.name)); cx.notify(); }, { kind: "ghost", a11y: "Select every skill" }),
            button(t, "sk-pick-none", "None", (_e, cx) => { p.selected = new Set(); cx.notify(); }, { kind: "ghost", a11y: "Select no skills" }),
          ] : []),
        ...p.skills.map(s => v_flex().gap(1).py(2)
          .child(checkbox(t, `sk-pick-${s.name}`, p.selected.has(s.name), (on, cx) => { on ? p.selected.add(s.name) : p.selected.delete(s.name); cx.notify(); }, `${s.name}${(k.list ?? []).includes(s.name) ? " (installed: would be replaced)" : ""}`))
          .children([s.description ? div().pl(22).text_size(11).text_color(t.dim).child(s.description) : null].filter(Boolean))),
        ...(chosen.length ? [command(t, "sk-add-cmd", `sbx ${K.addArgv(c.repo ?? p.repo, chosen.map(s => s.name), { force: replacing.length > 0 }).filter(a => a !== "--no-input").join(" ")}`)] : []),
        h_flex().child(button(t, "sk-add-go", replacing.length ? `Add ${chosen.length} (replace ${replacing.length})…` : `Add ${chosen.length}…`, (_e, cx) => this.addSkills(cx), { kind: "primary", disabled: !chosen.length })),
      ] : []),
    ], { subtitle: "Skills are instructions and scripts agents follow. Add only repositories you trust." });
  }

  previewSkills(cx) {
    const k = this.skState();
    const c = K.checkRepo(k.inputs.repo.value());
    if (c.errors.length || k.previewing) return;
    cx.spawn(async cx => {
      k.previewing = true; k.preview = null;
      try {
        cx.notify();
        const cache = `${appHome().replace(/[\\/]+$/, "")}/data/docker-sbx/skill-preview.git`;
        const a = K.previewArgv(c.gitUrl, cache);
        const step = async (argv, timeout = TIMEOUTS.info) => { const r = await this.git(argv, timeout); if (r.code !== 0) throw new Error(out(r) || `git exited ${r.code}`); return r.stdout; };
        await step(a.init);
        await step(a.fetch, TIMEOUTS.start);
        const head = (await step(a.head)).trim();
        const files = K.skillFiles(await step(a.list));
        const skills = [];
        for (const f of files) skills.push(K.parseSkillMd(await step(a.show(f)), f));
        // sbx installs and selects a skill by its front-matter name (verified: not the folder).
        const named = skills.filter(s => s.name && K.validSkillName(s.name));
        k.preview = named.length ? { repo: c.repo, head, skills: named, selected: new Set(named.map(s => s.name)) } : { error: "No SKILL.md with a usable name there: sbx would find nothing to add." };
      } catch (e) {
        k.preview = { error: /ENOENT|not found|No such file/i.test(String(e)) ? "git isn't installed or wasn't found, so the panel can't preview. sbx skills add works without it (in a terminal)." : `git couldn't read it: ${cleanForDisplay(String(e?.message ?? e), 240)}` };
      } finally { k.previewing = false; cx.notify(); }
    });
  }

  addSkills(cx) {
    const k = this.skState(), p = k.preview;
    if (!p?.skills) return;
    const chosen = p.skills.filter(s => p.selected.has(s.name)).map(s => s.name);
    const replacing = chosen.filter(n => (k.list ?? []).includes(n));
    const argv = K.addArgv(p.repo, chosen, { force: replacing.length > 0 });
    cx.spawn(async cx => {
      const yes = await this.confirm({
        title: `Add ${chosen.length} skill${chosen.length === 1 ? "" : "s"} to every sandbox?`,
        detail: [
          `${chosen.join(", ")} from ${K.displayRepo(p.repo)} (at ${short(p.head)} when previewed; sbx downloads the current version).`,
          replacing.length ? `Replaces the installed ${replacing.join(", ")} completely, including any local changes.` : null,
          "Agents in sandboxes that share the store can follow these skills' instructions and run their scripts.",
          `Command: sbx ${argv.filter(a => a !== "--no-input").join(" ")}`,
        ].filter(Boolean).join("\n\n"),
        confirmLabel: replacing.length ? "Add and replace" : "Add", danger: replacing.length > 0,
      });
      if (!yes) return;
      await this.skillRun(cx, argv, null, null);
      const missing = chosen.filter(n => !(k.list ?? []).includes(n));
      if (k.result?.ok !== false) k.result = missing.length ? { ok: false, text: `sbx finished, but ${missing.join(", ")} isn't listed.` } : { ok: true, text: `Added ${chosen.join(", ")}. ${K.REACH_NOTE}` };
      if (!missing.length) { k.preview = null; k.inputs.repo.set_value(""); }
      cx.notify();
    });
  }

  updateSkill(cx, name) {
    const k = this.skState(), src = k.sources.get(name);
    cx.spawn(async cx => {
      const yes = await this.confirm({
        title: `Update ${name}?`,
        detail: [`Downloads the current version from ${src?.repository ?? "its repository"} and replaces ${name} completely, including any local changes to it.`, `Command: sbx skills update ${name}`].join("\n\n"),
        confirmLabel: "Update",
      });
      if (!yes) return;
      const before = src?.commit;
      await this.skillRun(cx, K.updateArgv([name]), null, name);
      const after = k.sources.get(name)?.commit;
      if (k.result?.ok !== false) k.result = { ok: true, text: after && before && after !== before ? `Updated ${name}: ${short(before)} → ${short(after)}.` : `${name} is already up to date.` };
      delete k.checks[name];
      cx.notify();
    });
  }

  removeSkill(cx, name) {
    const k = this.skState();
    cx.spawn(async cx => {
      const yes = await this.confirm({
        title: `Remove ${name} from every sandbox?`,
        detail: [`Removes ${name} from sbx's store. Sandboxes that share the store lose it right away; agents that already read it may keep using what they read until their next session. There's no undo${k.sources.get(name) ? ", but it can be added again from its repository" : ""}.`, `Command: sbx skills rm --force ${name}`].join("\n\n"),
        confirmLabel: "Remove skill", danger: true,
      });
      if (!yes) return;
      await this.skillRun(cx, K.removeArgv([name]), null, name);
      const gone = !(k.list ?? []).includes(name);
      if (k.result?.ok !== false) k.result = gone ? { ok: true, text: `Removed ${name}.` } : { ok: false, text: `sbx finished, but ${name} is still listed.` };
      cx.notify();
    });
  }

  async skillRun(cx, argv, okText, name) {
    const k = this.skState();
    k.busy = name; k.result = null;
    try {
      cx.notify();
      const r = await this.sbx(argv, TIMEOUTS.start);
      k.result = r.code === 0 ? (okText ? { ok: true, text: okText } : null) : { ok: false, text: `sbx refused: ${out(r)}` };
    } catch (e) { k.result = { ok: false, text: cleanForDisplay(String(e?.message ?? e), 200) }; }
    k.busy = null;
    await this.loadSkills(cx);
  }

  // ---- import from agent folders on this computer ----------------------------------------

  renderSkillImport(t, k) {
    const d = k.imp;
    const existing = d?.would?.filter(w => (k.list ?? []).includes(w.name)) ?? [];
    return card(t, "sk-import", "Import from agents on this computer", [
      div().text_size(11).text_color(t.dim).child("sbx copies skills from ~/.agents/skills, ~/.claude/skills and other agent folders into its store. Preview first: it changes nothing."),
      h_flex().gap(8).items_center()
        .child(button(t, "sk-imp-preview", k.importing ? "Reading…" : "Preview import", (_e, cx) => cx.spawn(async cx => this.previewImport(cx)), { disabled: k.importing }))
        .children([k.importing ? spinner(t) : null].filter(Boolean)),
      ...(d?.error ? [statusLine(t, "sk-imp-err", "error", d.error)] : []),
      ...(d && !d.error ? [
        div().text_size(12).child(d.total ? `${d.total} skill${d.total === 1 ? "" : "s"} would be imported: ${d.would.map(w => w.name).join(", ")}.` : "Nothing to import."),
        ...(d.folders.length ? [div().text_size(11).text_color(t.dim).child(`Folders checked: ${d.folders.map(f => `${f.path}${f.found ? "" : " (none)"}`).join(", ")}.`)] : []),
        ...(d.skipped.length ? [div().text_size(11).text_color(t.dim).child(`${d.skipped.length} skipped (a skill of the same name came from an earlier folder, or dot-named).`)] : []),
        ...(d.total ? [h_flex().child(button(t, "sk-imp-go", existing.length ? `Import (replace ${existing.length})…` : "Import…", (_e, cx) => this.importSkills(cx), { kind: "primary" }))] : []),
      ] : []),
    ]);
  }

  async previewImport(cx) {
    const k = this.skState();
    k.importing = true;
    try {
      cx.notify();
      const r = await this.sbx(K.importDryRunArgv(), TIMEOUTS.info);
      k.imp = r.code === 0 ? K.parseImportDryRun(r.stdout + "\n" + r.stderr) : { error: `sbx refused: ${out(r)}` };
    } catch (e) { k.imp = { error: cleanForDisplay(String(e?.message ?? e), 200) }; }
    finally { k.importing = false; cx.notify(); }
  }

  importSkills(cx) {
    const k = this.skState(), d = k.imp;
    if (!d?.total) return;
    const existing = d.would.filter(w => (k.list ?? []).includes(w.name)).map(w => w.name);
    const argv = K.importArgv({ force: existing.length > 0 });
    cx.spawn(async cx => {
      const yes = await this.confirm({
        title: `Import ${d.total} skill${d.total === 1 ? "" : "s"} into every sandbox?`,
        detail: [
          `${d.would.map(w => w.name).join(", ")}.`,
          existing.length ? `Replaces the installed ${existing.join(", ")} completely, removing files the agent folders don't have.` : null,
          "Imported skills can't be updated from a repository later unless you add them from one.",
          `Command: sbx ${argv.filter(a => a !== "--no-input").join(" ")}`,
        ].filter(Boolean).join("\n\n"),
        confirmLabel: existing.length ? "Import and replace" : "Import", danger: existing.length > 0,
      });
      if (!yes) return;
      await this.skillRun(cx, argv, `Imported ${d.total} skill${d.total === 1 ? "" : "s"}. ${K.REACH_NOTE}`, null);
      k.imp = null;
      cx.notify();
    });
  }
}
