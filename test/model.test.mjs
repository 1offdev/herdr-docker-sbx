import assert from "node:assert/strict";
import test from "node:test";
import { agentKey, agentLaunch, canResume, findAgent, findSpace, sandboxFolder } from "../mods/docker-sbx/lib/agents.js";
import { classifyTransition, diffStates, noteRequest, RESTART_AFTER_STOP_MS } from "../mods/docker-sbx/lib/external.js";
import { buildRows, filterRows, rowActions, sortRows, staleRegistrations, summarize } from "../mods/docker-sbx/lib/model.js";
import { parseMachines } from "../mods/docker-sbx/lib/hc.js";
import { parseList } from "../mods/docker-sbx/lib/sbx.js";
import { detectCapabilities } from "../mods/docker-sbx/lib/caps.js";

const sandboxes = parseList([
  { name: "alpha", status: "running", agent: "codex", workspaces: ["/w/alpha"], mounts: ["/w/alpha:/w/alpha"], last_used_at: "2026-12-05T10:00:00Z" },
  { name: "beta", status: "stopped", agent: "claude", workspaces: ["/w/beta"], last_used_at: "2026-12-04T10:00:00Z" },
  { name: "gamma", status: "running", agent: "shell", workspaces: ["/w/gamma"], last_used_at: "2026-12-05T11:00:00Z" },
  { name: "delta", status: "running (not responding)", agent: "codex", workspaces: ["/w/delta"] },
  { name: "eps", status: "stopped", agent: "codex", workspaces: ["/w/eps"] },
  { name: "zeta", status: "running", agent: "codex", workspaces: ["/w/zeta"] },
]);
const machines = parseMachines({ machines: [
  { name: "alpha", target: "alpha.sbx", state: "connected", version: "0.1.23" },
  { name: "beta", target: "beta.sbx", state: "unreachable", why: "sandbox stopped" },
  { name: "gamma", target: "me@10.0.0.9", state: "connected" },
  { name: "delta", target: "sbx exec -i delta sh -c", via: true, state: "connected", version: "0.1.9" },
  { name: "gone", target: "gone.sbx", state: "unreachable" },
  { name: "vps", target: "me@vps", state: "connected" },
] });
const spaces = [{ id: "alpha/sp1", machine: "alpha", folder: "/w/alpha" }, { id: "s2", machine: null, folder: "/h" }];
const agents = [
  { address: "alpha/t1", space: "alpha/sp1", status: "working", program: { key: "codex" }, app: "codex" },
  { address: "alpha/t2", space: "alpha/sp1", status: "blocked", program: { key: "claude" }, app: "claude-code" },
  { address: "t9", space: "s2", status: "working", program: { key: "codex" } },
];
const terminals = [{ address: "alpha/t1" }, { address: "alpha/t2" }, { address: "alpha/t3" }, { address: "t9" }];
const rows = buildRows({ sandboxes, machines, spaces, agents, terminals, managed: { eps: { machine: { name: "eps", target: "eps.sbx" } } }, localHc: "0.1.23" });
const row = n => rows.find(r => r.name === n);

test("rows keep Docker state, Herdr registration, connection and sessions apart", () => {
  const a = row("alpha");
  assert.deepEqual([a.lifecycle, a.registration.kind, a.connection], ["running", "ssh", "connected"]);
  assert.deepEqual(a.sessions, { spaces: 1, terminals: 3, agents: 2, working: 1, blocked: 1 });
  assert.equal(a.folder, "/w/alpha");
  assert.equal(a.agentKey, "codex");
  assert.ok(a.resumable);
  // Registered but stopped: the redial warning; not running ≠ not registered.
  const b = row("beta");
  assert.deepEqual([b.lifecycle, b.registration.kind, b.connection], ["stopped", "ssh", "unreachable"]);
  assert.ok(b.warnings.some(w => w.code === "registered-while-stopped"));
  // Running but not in Herdr: a same-named machine elsewhere is a conflict, not a registration.
  const g = row("gamma");
  assert.deepEqual([g.registration.kind, g.connection, g.agentKey], ["conflict", null, null]);
  assert.ok(g.warnings.some(w => w.code === "name-conflict"));
  const d = row("delta");
  assert.equal(d.registration.kind, "via-sbx-exec");
  assert.deepEqual(d.warnings.map(w => w.code).sort(), ["remote-core-old", "unresponsive", "via-sbx-exec"]);
  assert.equal(row("eps").registration.kind, "paused");
  assert.equal(row("zeta").registration.kind, "none");
  assert.deepEqual(staleRegistrations(machines, sandboxes), [{ machine: "gone", target: "gone.sbx", state: "unreachable" }]);
  assert.deepEqual(summarize(rows), { total: 6, running: 3, inHerdr: 3, attention: 3 });
});

test("search, status filters and sorting", () => {
  assert.deepEqual(filterRows(rows, { filter: "running" }).map(r => r.name), ["alpha", "gamma", "delta", "zeta"]);
  assert.deepEqual(filterRows(rows, { filter: "stopped" }).map(r => r.name), ["beta", "eps"]);
  assert.deepEqual(filterRows(rows, { filter: "herdr" }).map(r => r.name), ["alpha", "beta", "delta", "eps"]);
  assert.deepEqual(filterRows(rows, { filter: "attention" }).map(r => r.name), ["beta", "gamma", "delta"]);
  assert.deepEqual(filterRows(rows, { query: "CLAUDE" }).map(r => r.name), ["beta"]);
  assert.deepEqual(filterRows(rows, { query: "/w/ze" }).map(r => r.name), ["zeta"]);
  assert.deepEqual(filterRows(rows, { query: "nothing" }), []);
  assert.deepEqual(sortRows(rows, "name").map(r => r.name), ["alpha", "beta", "delta", "eps", "gamma", "zeta"]);
  assert.deepEqual(sortRows(rows, "state").map(r => r.name).slice(0, 3), ["alpha", "gamma", "zeta"]);
  assert.deepEqual(sortRows(rows, "recent").map(r => r.name).slice(0, 3), ["gamma", "alpha", "beta"]);
});

test("actions follow state and capabilities; unavailable ones explain why", () => {
  const all = r => rowActions(r).filter(a => a.enabled).map(a => a.id);
  const ids = r => all(r).filter(id => id !== "duplicate" && id !== "delete");
  // 0.3.0: Duplicate and Delete for every settled sandbox, never while it is starting or stopping.
  for (const n of ["alpha", "beta", "zeta", "eps"]) assert.deepEqual(all(row(n)).slice(-2), ["duplicate", "delete"], n);
  assert.deepEqual(ids(row("alpha")), ["stop", "restart", "agent", "resume", "shell", "new-agent", "docker-agent", "unregister"]);
  assert.deepEqual(ids(row("beta")), ["start", "repair", "unregister"]);
  assert.deepEqual(ids(row("gamma")), ["stop", "restart"]);
  assert.deepEqual(ids(row("zeta")), ["stop", "restart", "register", "docker-agent"]);
  assert.deepEqual(ids(row("eps")), ["start", "unregister"]); // paused: Start restores the machine
  assert.ok(rowActions(row("alpha"), {}, true).every(a => !a.enabled && /Another action/.test(a.reason)));
  const { caps } = detectCapabilities({}, {});
  const start = rowActions(row("beta"), caps).find(a => a.id === "start");
  assert.equal(start.enabled, false);
  assert.match(start.reason, /cannot start|sbx/);
});

test("agents: Herdr's launcher argv, verified resume, no silent shell fallback", () => {
  const entries = [
    { key: "codex", name: "Codex", run: ["codex", "--no-daemon"], installed: true },
    { key: "claude", name: "Claude Code", run: ["claude"], installed: false },
    { key: "opencode", name: "OpenCode", run: ["opencode"], installed: true },
  ];
  assert.deepEqual(agentLaunch(entries, "codex"), { argv: ["codex", "--no-daemon"], name: "Codex" });
  assert.deepEqual(agentLaunch(entries, "codex", { resume: true }).argv.slice(3), ["sh", "codex", "--no-daemon", "resume", "--last"]);
  assert.deepEqual(agentLaunch(entries, "codex", { resume: true }).argv.slice(0, 2), ["sh", "-c"]);
  assert.equal(agentLaunch(entries, "claude").error, "agent-missing");
  assert.equal(agentLaunch(entries, "opencode", { resume: true }).error, "resume-unsupported");
  assert.equal(agentLaunch(entries, "kiro").error, "agent-unknown");
  assert.equal(agentLaunch(entries, null).error, "no-agent");
  assert.equal(agentLaunch([{ key: "codex", run: ["codex", "x\u0007"], installed: true }], "codex").error, "agent-unknown");
  assert.ok(!agentLaunch(entries, "codex").argv.some(a => /dangerous|bypass|yolo/.test(a)));
  assert.equal(agentKey("shell"), null);
  assert.equal(agentKey("Docker-Agent"), "docker-agent");
  assert.ok(canResume("claude") && !canResume("shell"));
  assert.deepEqual(agentLaunch([{ key: "claude", run: ["claude"], installed: true }], "claude", { resume: true }).argv.slice(4), ["claude", "--continue"]);
  assert.equal(sandboxFolder({ mounts: ["C:\\p:/c/p"], workspaces: ["C:\\p"] }), "/c/p");
  assert.equal(sandboxFolder({ mounts: [], workspaces: ["/w/x"] }), "/w/x");
  assert.equal(sandboxFolder({ mounts: [], workspaces: ["C:\\p"] }), null);
  assert.equal(findSpace(spaces, "alpha", "/w/alpha").space.id, "alpha/sp1");
  assert.equal(findSpace(spaces, "alpha", "/other").space, null);
  assert.equal(findAgent(agents, "alpha/sp1", "claude").address, "alpha/t2");
  assert.equal(findAgent(agents, "alpha/sp1", "opencode"), null);
  assert.equal(findAgent(agents, "alpha/sp1", "claude").how, "agent");
  // Not reporting yet (e.g. at a sign-in screen): found among the machine's live terminals.
  const terms = [
    { address: "beta/t1", state: "live", program: { key: "codex" } },
    { address: "alpha/t9", state: "finished", program: { key: "codex" } },
    { address: "alpha/t7", state: "live", program: { key: "codex" } },
  ];
  assert.deepEqual(findAgent([], "alpha/sp1", "codex", terms, "alpha"), { address: "alpha/t7", how: "terminal" });
  assert.equal(findAgent([], null, "codex", terms, "gamma"), null);
  assert.equal(findAgent([], null, null, terms, "alpha"), null);
});

test("external changes: reported once, cautious, never blamed", () => {
  const t0 = 1_000_000;
  let req = noteRequest([], "alpha", "stop", t0);
  assert.equal(classifyTransition("alpha", "running", "stopped", req, null, t0 + 5_000).requested, true);
  // Restarted after our verified stop, without a start request.
  const c = classifyTransition("alpha", "stopped", "running", req, t0 + 10_000, t0 + 60_000);
  assert.ok(c.restartedAfterStop && !c.requested);
  assert.match(c.message, /started again outside this panel/);
  assert.match(c.message, /may have reconnected/);
  assert.doesNotMatch(c.message, /\b(Herdr Core|ChatGPT|Codex)\b/);
  assert.equal(classifyTransition("alpha", "stopped", "running", req, t0, t0 + RESTART_AFTER_STOP_MS + 1).restartedAfterStop, false);
  req = noteRequest(req, "alpha", "start", t0 + 30_000);
  assert.equal(classifyTransition("alpha", "stopped", "running", req, t0 + 10_000, t0 + 40_000).requested, true);
  assert.equal(classifyTransition("x", "running", "running", [], null, t0), null);
  assert.equal(classifyTransition("x", "unknown", "running", [], null, t0), null);
  const prev = new Map([["a", "running"], ["b", "stopped"]]);
  const next = new Map([["a", "stopped"], ["c", "running"]]);
  assert.deepEqual(diffStates(prev, next, [], {}, t0).map(x => [x.sandbox, x.from, x.to]).sort(), [["a", "running", "stopped"], ["b", "stopped", "missing"], ["c", "missing", "running"]]);
  assert.deepEqual(diffStates(null, next, [], {}, t0), []);
  assert.ok(noteRequest(Array.from({ length: 5 }, (_, i) => ({ sandbox: "a", action: "stop", at: 0 })), "a", "start", RESTART_AFTER_STOP_MS * 3).length === 1);
});
