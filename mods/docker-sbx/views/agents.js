// Agents section: installed agent version per sandbox, the kit it came from, the newest
// kit Docker publishes, and the agent's own updater where one exists. Mixed into the panel;
// decisions live in lib/agentversion.js.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { binaryFromKit, compareVersions, curlArgv, hubTagsUrl, kitOf, parseHubTags, parseVersion, UPDATERS, updateAdvice, updateArgv, versionArgv } from "../lib/agentversion.js";
import { TIMEOUTS } from "../lib/platform.js";
import { cleanForDisplay } from "../lib/redact.js";
import { button, card, spinner, statusLine } from "../ui.js";

export class AgentsView {
  agState() { return (this.ag ??= { info: {}, hub: {}, bins: {}, checking: false, busy: null, result: {}, open: null, checkedAt: null }); }

  enterAgents(cx) { const a = this.agState(); if (!a.checkedAt && !a.checking) cx.spawn(async cx => this.checkAgents(cx, false)); }

  /** Reads versions (running sandboxes only) and, with `online`, Docker Hub's kit tags. */
  async checkAgents(cx, online = true) {
    const a = this.agState();
    if (a.checking) return;
    a.checking = true; cx.notify();
    const json = async argv => { try { const r = await this.sbx(argv, TIMEOUTS.info); return r.code === 0 ? r.stdout : null; } catch { return null; } };
    for (const s of (this.sandboxes ?? []).filter(x => x.agent && x.agent !== "shell")) {
      const info = { agent: s.agent, running: s.status === "running" };
      try { info.kit = kitOf(JSON.parse((await json(["--no-input", "inspect", s.name, "--json"])) ?? "null")); } catch { info.kit = null; }
      if (info.kit && !(info.kit.ref in a.bins)) a.bins[info.kit.ref] = binaryFromKit(await json(["--no-input", "kit", "inspect", info.kit.ref]));
      info.binary = (info.kit && a.bins[info.kit.ref]) || (/^[a-z0-9-]{2,30}$/.test(s.agent) ? s.agent : null);
      if (info.running && info.binary) {
        try { const r = await this.sbx(versionArgv(s.name, info.binary), TIMEOUTS.info); info.installed = r.code === 0 ? parseVersion(r.stdout) : null; info.versionError = r.code === 0 ? null : cleanForDisplay(r.stderr || r.stdout, 160); }
        catch (e) { info.versionError = cleanForDisplay(String(e?.message ?? e), 160); }
      }
      if (online && info.kit && !a.hub[info.kit.repo]) {
        const url = hubTagsUrl(info.kit.repo);
        if (url) {
          try { const r = await this.curl(curlArgv(url), TIMEOUTS.info); a.hub[info.kit.repo] = r.code === 0 ? { text: r.stdout } : { error: cleanForDisplay(r.stderr, 160) || `curl exited ${r.code}` }; }
          catch (e) { a.hub[info.kit.repo] = { error: cleanForDisplay(String(e?.message ?? e), 160) }; }
        } else a.hub[info.kit.repo] = { error: "Not a Docker Hub kit: no version list." };
      }
      const ref = info.kit, hub = ref ? a.hub[ref.repo] : null;
      const tags = hub?.text ? parseHubTags(hub.text, ref.digest) : { kit: null, latest: null, newer: null };
      Object.assign(info, { kitRef: ref, kit: tags.kit, latest: tags.latest, newer: tags.newer, hubError: hub?.error ?? null });
      a.info[s.name] = info;
      cx.notify();
    }
    a.checking = false; a.checkedAt = Date.now();
    cx.notify();
  }

  renderAgents(t, rows, _stale, cx) {
    const a = this.agState();
    this.enterAgents(cx);
    const body = v_flex().id("agents").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(10).gap(8);
    body.child(div().text_size(11).text_color(t.dim).child("Each sandbox's agent comes from a Docker kit image tagged with the agent's version. Existing sandboxes keep the version they were created with; Docker's way to get a newer kit is a new sandbox. Codex and Claude Code can also update themselves inside a sandbox. Versions are read only from running sandboxes."));
    body.child(h_flex().gap(8).items_center()
      .child(button(t, "ag-check", a.checking ? "Checking…" : "Check for updates", (_e, cx) => cx.spawn(async cx => { a.hub = {}; await this.checkAgents(cx, true); }), { kind: "primary", disabled: a.checking, tooltip: "Reads versions inside running sandboxes and Docker Hub's kit tags (hub.docker.com)." }))
      .children([a.checking ? spinner(t) : null].filter(Boolean))
      .child(div().text_size(11).text_color(t.dim).child(a.checkedAt ? `Checked ${new Date(a.checkedAt).toLocaleTimeString?.() ?? ""}` : "")));
    const list = (this.sandboxes ?? []).filter(x => x.agent && x.agent !== "shell");
    if (!list.length) return body.child(div().py(12).text_size(12).text_color(t.muted).child("No agent sandboxes."));
    return body.children(list.map(s => this.renderAgentRow(t, s, a.info[s.name], rows?.find(r => r.name === s.name))));
  }

  renderAgentRow(t, s, info, row) {
    const a = this.agState();
    const status = !info ? "Not checked yet" : !info.running ? "Stopped: start it to read the installed version" : info.versionError ? `Couldn't read the version: ${info.versionError}` : null;
    const newer = info?.newer === true, canUpdate = !!UPDATERS[s.agent] && info?.running;
    const res = a.result[s.name];
    return card(t, `ag-${s.name}`, `${s.name} · ${s.agent}`, [
      h_flex().gap(16).flex_wrap().text_size(12)
        .child(div().child(`Installed: ${info?.installed ?? "—"}`))
        .child(div().child(`Kit: ${info?.kit ?? (info?.kitRef ? "unknown tag" : "—")}`))
        .child(div().child(`Newest kit: ${info?.latest ?? (info?.hubError ? "unavailable" : "—")}`)),
      ...(status ? [div().text_size(11).text_color(t.dim).child(status)] : []),
      ...(info?.hubError ? [div().text_size(11).text_color(t.dim).child(`Docker Hub: ${info.hubError}`)] : []),
      ...(newer && info.installed && compareVersions(info.installed, info.latest) >= 0 ? [statusLine(t, `ag-upd-${s.name}`, "success", `The agent is current (${info.installed}, updated inside this sandbox); it was created from the older ${info.kit} kit.`)]
        : newer ? [statusLine(t, `ag-newer-${s.name}`, "info", `Docker publishes a newer ${s.agent} kit (${info.latest}).`)] : info?.latest && info.kit && !newer ? [statusLine(t, `ag-cur-${s.name}`, "success", "Created from the newest kit.")] : []),
      ...(res ? [statusLine(t, `ag-res-${s.name}`, res.ok ? "success" : "error", res.text)] : []),
      h_flex().gap(6).flex_wrap()
        .children([canUpdate ? button(t, `ag-up-${s.name}`, a.busy === s.name ? "Updating…" : `Update ${s.agent}…`, (_e, cx) => this.updateAgent(cx, s, info, row), { disabled: !!a.busy }) : null].filter(Boolean))
        .children([a.busy === s.name ? spinner(t) : null].filter(Boolean))
        .child(button(t, `ag-how-${s.name}`, a.open === s.name ? "Hide" : "How to update", (_e, cx) => { a.open = a.open === s.name ? null : s.name; cx.notify(); }, { kind: "ghost" })),
      ...(a.open === s.name ? updateAdvice({ agent: s.agent, sandbox: s.name, installed: info?.installed, kit: info?.kit, latest: info?.latest, repo: info?.kitRef?.repo }).map(l => div().text_size(11).text_color(t.muted).child(l)) : []),
    ], { subtitle: info?.kitRef?.repo ?? null });
  }

  updateAgent(cx, s, info, row) {
    const a = this.agState();
    const argv = updateArgv(s.name, s.agent);
    if (!argv || a.busy) return;
    cx.spawn(async cx => {
      const working = row?.sessions?.working ?? 0;
      const yes = await this.confirm({
        title: `Update ${s.agent} in ${s.name}?`,
        detail: [
          `Runs ${UPDATERS[s.agent].what} inside ${s.name}. It downloads from the vendor through Docker's proxy, so your network rules apply (an approval may be needed).`,
          working ? `${working} agent session${working === 1 ? " is" : "s are"} working in ${s.name}. Nothing is stopped: running sessions keep the version they started with; new sessions get the update.` : "Open sessions keep the version they started with; new sessions get the update.",
          "Conversation histories inside the sandbox aren't touched. The kit isn't changed: new sandboxes still start from it.",
          `Command: sbx exec ${s.name} ${UPDATERS[s.agent].argv.join(" ")}`,
        ].join("\n\n"),
        confirmLabel: "Update",
      });
      if (!yes) return;
      a.busy = s.name; a.result[s.name] = null; cx.notify();
      const before = info?.installed ?? null;
      try {
        const r = await this.sbx(argv, TIMEOUTS.download);
        let after = null;
        if (info?.binary) { try { after = parseVersion((await this.sbx(versionArgv(s.name, info.binary), TIMEOUTS.info)).stdout); } catch { after = null; } }
        if (a.info[s.name] && after) a.info[s.name].installed = after;
        const tail = cleanForDisplay((r.stdout || r.stderr).trim().split(/\r?\n/).slice(-2).join(" "), 240);
        a.result[s.name] = r.code !== 0 ? { ok: false, text: `The updater failed (exit ${r.code}): ${tail || cleanForDisplay(r.stderr, 240)}` }
          : { ok: true, text: after ? (before && after !== before ? `Updated ${s.agent}: ${before} → ${after} (verified with --version).` : `${s.agent} is at ${after} (verified with --version); it was already the newest the updater offers.`) : `The updater finished: ${tail}. Couldn't read the version afterwards.` };
      } catch (e) { a.result[s.name] = { ok: false, text: cleanForDisplay(String(e?.message ?? e), 240) }; }
      a.busy = null; cx.notify();
    });
  }
}
