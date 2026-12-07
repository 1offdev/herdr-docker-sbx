// Security regressions (trust boundary and launch paths). Protocol-level facts these tests rely
// on were verified with two isolated Herdr Core 0.1.23 instances.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildRows, rowActions } from "../mods/docker-sbx/lib/model.js";
import { parseList, sbxArgs } from "../mods/docker-sbx/lib/sbx.js";
import { parseMachines } from "../mods/docker-sbx/lib/hc.js";
import { agentLaunch } from "../mods/docker-sbx/lib/agents.js";

const sandboxes = parseList([{ name: "box", status: "running", agent: "codex", workspaces: ["/w/box"] }, { name: "other", status: "running", agent: "claude", workspaces: ["/w/o"] }]);
const machines = parseMachines({ machines: [{ name: "box", target: "box.sbx", state: "connected", version: "0.1.23" }, { name: "other", target: "other.sbx", state: "connected", version: "0.1.23" }] });
const rowsWith = terminals => buildRows({ sandboxes, machines, spaces: [], agents: [], terminals, managed: {}, localHc: "0.1.23" });

test("a sandbox terminal started from a host terminal is flagged (parent-link)", () => {
  const r = rowsWith([{ address: "box/t1", parent: "t4", state: "live" }, { address: "box/t2", state: "live" }]).find(x => x.name === "box");
  const w = r.warnings.find(x => x.code === "parent-link");
  assert.ok(w, "warning present");
  assert.match(w.text, /box\/t1/);
  assert.match(w.text, /a terminal on this computer/);
  assert.match(w.text, /--no-parent/);
  assert.deepEqual(w.terminals, [{ address: "box/t1", parent: "t4" }]);
});

test("links inside the same sandbox, finished terminals and unlinked terminals are not flagged", () => {
  const r = rowsWith([{ address: "box/t2", parent: "box/t1", state: "live" }, { address: "box/t3", parent: "t9", state: "finished" }, { address: "box/t4", state: "live" }]).find(x => x.name === "box");
  assert.equal(r.warnings.find(x => x.code === "parent-link"), undefined);
});

test("a link to another machine (cross-sandbox) is flagged with that machine", () => {
  const r = rowsWith([{ address: "box/t1", parent: "other/t2", state: "live" }]).find(x => x.name === "box");
  assert.match(r.warnings.find(x => x.code === "parent-link").text, /a terminal on other/);
});

test("the mod never creates parent links: sessions are Desktop tabs, never `hc run --on`", () => {
  const main = readFileSync(new URL("../mods/docker-sbx/main.js", import.meta.url), "utf8");
  assert.ok(!/["']run["'],\s*["']--on["']/.test(main) && !/hc run --on/.test(main.replace(/\/\/.*$/gm, "")), "no hc run --on");
  assert.ok(!/parent\s*:/.test(main), "no parent passed to tab.new/space.new");
  const lib = readFileSync(new URL("../mods/docker-sbx/lib/hc.js", import.meta.url), "utf8");
  assert.ok(!/"run"/.test(lib), "the hc argv builders have no run");
});

test("agent launches are Herdr's own argv, no extra flags, no host shell", () => {
  const entries = [{ key: "codex", name: "Codex", installed: true, run: ["codex", "--no-daemon"] }];
  assert.deepEqual(agentLaunch(entries, "codex").argv, ["codex", "--no-daemon"]);
  assert.ok(!agentLaunch(entries, "codex").argv.some(a => /dangerously|yolo|bypass/i.test(a)));
});

test("Docker launcher action: only for a running sandbox with an agent; argv is a validated name", () => {
  const [box] = rowsWith([]);
  assert.ok(rowActions(box).some(a => a.id === "docker-agent" && a.enabled));
  assert.ok(!rowActions({ ...box, lifecycle: "stopped" }).some(a => a.id === "docker-agent"));
  assert.deepEqual(sbxArgs.attach("box"), ["run", "--name", "box"]);
  assert.throws(() => sbxArgs.attach("box; rm -rf /"));
  assert.throws(() => sbxArgs.attach("--help"));
});

test("0.2.2: every Herdr launch prepares Docker's environment first, only for running sandboxes", () => {
  const src = readFileSync(new URL("../mods/docker-sbx/main.js", import.meta.url), "utf8");
  const body = src.slice(src.indexOf("async openSession("), src.indexOf("openDockerLauncher(row) {"));
  const prep = body.indexOf("lifecycle.prepareEnv(deps, row.name)");
  assert.ok(prep > 0, "openSession calls prepareEnv");
  assert.ok(body.indexOf('row.lifecycle !== "running"') < prep, "running check comes first");
  assert.ok(prep < body.indexOf('run("tab.new"') && prep < body.indexOf('run("space.new"'), "before any terminal opens");
  // The agent argv is still Herdr's own (no wrapper, no environment values on the command line).
  assert.match(body, /argv: launch\.argv/);
  assert.doesNotMatch(src, /HTTPS_PROXY|SSL_CERT_FILE/, "main.js never handles proxy or certificate values");
  const lib = readFileSync(new URL("../mods/docker-sbx/lib/sandboxenv.js", import.meta.url), "utf8");
  assert.doesNotMatch(lib, /proxy\.docker|:3128|gateway\.docker\.internal/, "no hard-coded proxy addresses");
  assert.doesNotMatch(lib, /localStorage|writeJson/, "nothing is persisted");
});
