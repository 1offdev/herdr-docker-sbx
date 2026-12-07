// Diagnostics (part of Settings & diagnostics; mixed into the panel; see main.js).
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { window } from "herdr";
import { nodePlatform } from "../lib/platform.js";
import { VERSION } from "../lib/version.js";
import { button, dot } from "../ui.js";

export class DiagnosticsView {
  renderDiagnostics(t, rows, stale, cx) {
    const v = x => x ?? "unknown";
    const kv = (k, val, color) => h_flex().gap(8).text_size(12).child(div().w(190).flex_none().text_color(t.dim).child(k)).child(h_flex().gap(6).items_center().flex_1().min_w(0).children([color ? dot(color) : null].filter(Boolean)).child(div().min_w(0).child(val)));
    const section = (title, children) => v_flex().gap(4).child(div().mt(6).text_size(12).font_semibold().text_color(t.muted).child(title)).children(children);
    const capNames = { list: "List sandboxes", start: "Start", stop: "Stop", setupSsh: "Set up the SSH endpoint", diagnose: "sbx diagnose", register: "Add to Herdr",
      unregister: "Remove from Herdr", installRemoteCore: "Install Herdr Core in a sandbox", updateRemoteCore: "Update a sandbox's Herdr Core", login: "Machine login",
      machineDisable: "Pause a machine without removing it" };
    const report = this.report(rows, stale);
    return v_flex().id("diagnostics").gap(2)
      .child(section("This build", [
        kv("Mod", `docker-sbx ${VERSION}`),
        kv("Build", this.build ? `${this.build.buildId}${this.build.commit ? ` · commit ${String(this.build.commit).slice(0, 12)}` : ""}${this.build.installedAt ? ` · installed ${String(this.build.installedAt).slice(0, 16).replace("T", " ")}` : ""}` : "development copy (not installed by the installer)"),
        kv("Host", `${v(this.build?.host?.platform ?? nodePlatform(window()?.platform))} ${this.build?.host?.arch ?? ""}`.trim()),
      ]))
      .child(section("Herdr", [
        kv("Herdr Desktop", v(this.versions.desktop)),
        kv("Herdr Core (this computer)", v(this.versions.hc), this.versions.hc ? t.ansi2 : t.blocked),
      ]))
      .child(section("Docker Sandboxes", [
        kv("sbx CLI", v(this.versions.sbxClient), this.versions.sbxClient ? t.ansi2 : t.blocked),
        kv("Daemon", `${v(this.versions.sbxServer)}${this.daemon ? ` · ${this.daemon}` : ""}`, this.daemon === "running" ? t.ansi2 : t.working),
        kv("*.sbx SSH endpoint", this.ssh == null ? "checking…" : this.ssh.missing ? "no ssh client found" : this.ssh.error ? `couldn't check: ${this.ssh.error}` : this.ssh.configured ? "configured" : "not configured", this.ssh?.configured ? t.ansi2 : t.working),
        ...(this.ssh?.warnings ?? []).map(w => kv("SSH warning", w.text, t.blocked)),
      ]))
      .child(section("Capabilities", Object.entries(this.caps).map(([k, c]) => kv(capNames[k] ?? k, c.available ? "available" : c.reason, c.available ? t.ansi2 : t.dim))))
      .children([this.capWarnings.length ? section("Compatibility", this.capWarnings.map(w => kv(w.code, w.text, t.working))) : null].filter(Boolean))
      .child(section("sbx diagnose", this.checks
        ? this.checks.map(c => kv(c.name, `${c.status}${c.message ? ` — ${c.message}` : ""}`, c.status === "pass" ? t.ansi2 : c.status === "fail" ? t.blocked : c.status === "warn" ? t.working : t.dim))
        : [h_flex().child(button(t, "run-diagnose", "Run sbx diagnose", (_e, cx) => this.panelAction("diagnose", cx)))]))
      .child(section("Report", [
        div().text_size(12).text_color(t.muted).child("A redacted summary to share when asking for help: versions, capabilities, sandbox states and recent errors. Token-like values and your home folder are masked; no environment values are included."),
        h_flex().gap(6).child(button(t, "copy-report", this.copied ? "Copied" : "Copy report", (_e, cx) => { cx.write_to_clipboard(report); this.copied = true; cx.notify(); cx.timer.after(2000, cx => { this.copied = false; cx.notify(); }); }, { kind: "primary" }))
          .child(button(t, "redetect", "Check again", (_e, cx) => this.panelAction("redetect", cx))),
      ]));
  }
}
