// Create, duplicate, delete and bulk actions.
// Validation, argv and previews are pure; create/remove/bulk run against a simulated sbx and hc.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { detectCapabilities, helpFlags } from "../mods/docker-sbx/lib/caps.js";
import {
  agentsFromSettings, createArgv, createEnv, createSummary, deletePlan, diskSize, envPairs, parseInspect, parsePublish, planDuplicate, removeArgv, settingValue, snapshotTag,
  validateCreate,
} from "../mods/docker-sbx/lib/create.js";
import { bulkConfirm, bulkSummary, planBulk, runBulk, skipReason } from "../mods/docker-sbx/lib/bulk.js";
import { diffStates, noteRequest } from "../mods/docker-sbx/lib/external.js";
import * as L from "../mods/docker-sbx/lib/lifecycle.js";

const help = f => readFileSync(new URL(`./fixtures/sbx-0.55-help/${f}.txt`, import.meta.url), "utf8");
const old = f => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8");
const json = v => JSON.stringify(v);

test("every create flag the panel uses is in sbx 0.55's create help", () => {
  const flags = helpFlags(help("create"));
  for (const f of ["--name", "--cpus", "--memory", "--kit", "--clone", "--deny-network", "--publish", "--skills", "--static-mcp", "--template", "--pull", "--no-progress"]) assert.ok(flags.has(f), f);
  assert.ok(helpFlags(help("rm")).has("--force"));
  const { caps, flags: f } = detectCapabilities({
    sbx: old("sbx/0.55.0/sbx_help.txt"), sbxRun: old("sbx/0.55.0/sbx_run_help.txt"), sbxSetupSsh: "x", hcMachine: old("hc/0.1.23/machine_help.txt"), hcMachineAdd: old("hc/0.1.23/machine_add_help.txt"),
    sbxCreate: help("create"), sbxPolicy: help("policy"), sbxPolicyApproval: help("policy_approval"), sbxSecret: help("secret"), sbxMcp: help("mcp"), sbxSkills: help("skills"), sbxTemplate: help("template"),
  }, { sbx: "0.55.0", hc: "0.1.23" });
  for (const k of ["create", "remove", "snapshot", "policyRules", "policyLog", "policyCheck", "approvals", "secrets", "customSecrets", "mcp", "mcpLoad", "skills", "skillsUpdate"]) assert.ok(caps[k].available, k);
  assert.ok(Object.values(f.create).every(Boolean));
  // Without the help texts every new feature says why it's unavailable.
  const none = detectCapabilities({ sbx: old("sbx/0.55.0/sbx_help.txt") }, {}).caps;
  for (const k of ["policyRules", "approvals", "secrets", "mcp", "skills", "snapshot"]) assert.ok(!none[k].available && none[k].reason, k);
});

test("agents come from sbx settings (kit.shortcuts), with a fallback", () => {
  const s = [{ key: "kit.shortcuts.codex", value: "x" }, { key: "kit.shortcuts.claude", value: "y" }, { key: "skills.defaultMode", value: "readonly" }];
  assert.deepEqual(agentsFromSettings(json(s)), ["claude", "codex"]);
  assert.ok(agentsFromSettings("not json").includes("codex"));
  assert.equal(settingValue(json(s), "skills.defaultMode"), "readonly");
});

test("create: validation per field, on every OS", () => {
  const ok = validateCreate({ name: "app-1", agent: "codex", workspaces: [{ host: "/Users/a/My Project ü" }] }, { platform: "darwin", agents: ["codex"] });
  assert.deepEqual(ok.errors, []);
  const fields = o => validateCreate(o, { platform: "linux", agents: ["codex"], existingNames: ["Taken"] }).errors.map(e => e.field);
  assert.deepEqual(fields({ name: "", agent: "" }), ["name", "agent"]);
  assert.deepEqual(fields({ name: "taken", agent: "codex" }), ["name"]);
  assert.deepEqual(fields({ name: "-x", agent: "codex" }), ["name"]);
  assert.deepEqual(fields({ name: "ok1", agent: "codex", workspaces: [{ host: "rel/x" }] }), ["workspace-0"]);
  assert.deepEqual(fields({ name: "ok1", agent: "codex", workspaces: [{ host: "/a:b" }] }), ["workspace-0"]);
  assert.deepEqual(fields({ name: "ok1", agent: "codex", workspaces: [{ host: "/a" }, { host: "/b", target: "relative" }] }), ["workspace-1"]);
  assert.deepEqual(fields({ name: "ok1", agent: "codex", workspaces: [{ host: "/a", target: "/w" }, { host: "/b", target: "/w" }] }), ["workspaces"]);
  assert.deepEqual(fields({ name: "ok1", agent: "codex", cpus: "1.5", memory: "100m" }), ["cpus", "memory"]);
  assert.deepEqual(fields({ name: "ok1", agent: "codex", clone: true }), ["clone"]);
  assert.deepEqual(fields({ name: "ok1", agent: "codex", publish: ["70000"], denyNetwork: ["a b"] }), ["deny-0", "publish-0"]);
  // Windows: drive letters and UNC are absolute; the drive colon isn't a HOST:TARGET separator.
  assert.deepEqual(validateCreate({ name: "w1", agent: "codex", workspaces: [{ host: "D:\\Work\\app" }, { host: "\\\\nas\\s\\p", target: "/data", readOnly: true }] }, { platform: "win32", agents: ["codex"] }).errors, []);
  assert.equal(validateCreate({ name: "w1", agent: "codex", workspaces: [{ host: "D:\\a:b" }] }, { platform: "win32" }).errors[0].field, "workspace-0");
  // Unknown agents are a warning: sbx has the last word.
  assert.equal(validateCreate({ name: "x1", agent: "newagent" }, { platform: "linux", agents: ["codex"] }).warnings[0].field, "agent");
});

test("create: ports default to loopback; other addresses need confirmation", () => {
  assert.deepEqual(parsePublish("8080"), { hostIp: null, hostPort: null, port: 8080, protocol: "tcp" });
  assert.equal(parsePublish("0.0.0.0:80:8080/udp").hostIp, "0.0.0.0");
  assert.equal(parsePublish("x"), null);
  const v = validateCreate({ name: "p1", agent: "codex", publish: ["3000", "0.0.0.0:81:80"] }, { platform: "linux" });
  assert.deepEqual(v.normalized.publish, ["127.0.0.1:3000:3000/tcp", "0.0.0.0:81:80/tcp"]);
  assert.equal(v.warnings.filter(w => w.confirm).length, 1);
});

test("create: argv is structured, flags before --, folders after it", () => {
  const n = validateCreate({
    name: "app-1", agent: "codex", workspaces: [{ host: "/w/-rf" }, { host: "/docs", target: "/workspace/docs", readOnly: true }], kits: ["git+https://e.x/k.git"],
    cpus: "4", memory: "8G", skills: "readonly", staticMcp: [], denyNetwork: ["**.bad.example"], publish: ["3000"],
  }, { platform: "linux" }).normalized;
  assert.deepEqual(createArgv(n), ["--no-input", "create", "--no-progress", "--name", "app-1", "--cpus", "4", "--memory", "8g", "--skills", "readonly",
    "--kit", "git+https://e.x/k.git", "--static-mcp", "none", "--deny-network", "**.bad.example", "--publish", "127.0.0.1:3000:3000/tcp", "--", "codex", "/w/-rf", "/docs:/workspace/docs:ro"]);
  assert.throws(() => createArgv({ ...n, name: "--x" }));
  const summary = createSummary(n, { home: "/w" }).join("\n");
  assert.match(summary, /\/docs \(this computer\) → \/workspace\/docs, read-only/);
  assert.match(summary, /~\/-rf \(this computer\) → \/w\/-rf \(same path inside the sandbox\), read-write/);
});

const inspect = {
  id: "abc", name: "src", agent: "codex", kits: ["docker/codex@sha256:1", "e.x/mix@sha256:2"], state: "running", workspace: "/w/src",
  host_mounts: [{ host_path: "/w/src", container_target: "/w/src", read_only: false }, { host_path: "/w/docs", container_target: "/docs", read_only: true }],
  mcp_mode: "dynamic", sessions: 1, effective_working_dir: "/w/src",
};
const rules = [
  { id: "r1", scope: "sandbox", sandbox: "src", resourceType: "network", decision: "allow", resources: ["api.example.com:443"], actions: ["net:connect:tcp"], createdVia: "added", editable: true },
  { id: "r2", scope: "sandbox", appliesTo: "src", resourceType: "network", decision: "deny", resources: ["**.ads.example"], createdVia: "added", editable: true },
  { id: "r3", scope: "global", resourceType: "network", decision: "allow", resources: ["**"], createdVia: "default", editable: true },
  { id: "r4", scope: "sandbox", sandbox: "src", resourceType: "network", decision: "allow", resources: ["x.example"], createdVia: "approval", editable: true },
  // Another sandbox's rule: never copied (found in the window run: the demo's sbx ignored the filter).
  { id: "r5", scope: "sandbox", sandbox: "other", resourceType: "network", decision: "allow", resources: ["other.example"], createdVia: "added", editable: true },
];

test("duplicate: configuration copied, filesystem/secrets/ports not, source untouched", () => {
  const src = parseInspect(json(inspect));
  const before = json(src);
  const p = planDuplicate(src, { name: "src-copy", rules, secrets: [{ kind: "service", label: "github", scope: "sandbox", sandbox: "src" }, { kind: "service", label: "openai", scope: "sandbox", sandbox: "other" }], ports: ["127.0.0.1:3000:3000"] });
  assert.equal(json(src), before);
  assert.deepEqual(p.options.workspaces, [{ host: "/w/src", target: null, readOnly: false }, { host: "/w/docs", target: "/docs", readOnly: true }]);
  assert.deepEqual(p.options.kits, ["e.x/mix@sha256:2"]);
  assert.deepEqual(p.options.denyNetwork, ["**.ads.example"]);
  assert.equal(p.options.template, null);
  assert.deepEqual(p.afterCreate.map(s => s.argv), [
    ["--no-input", "policy", "allow", "network", "--sandbox", "src-copy", "--protocol", "tcp", "api.example.com:443"],
    ["--no-input", "policy", "allow", "network", "--sandbox", "src-copy", "x.example"],
  ]);
  const text = [...p.copied, ...p.notCopied].join("\n");
  assert.match(text, /values are never copied/);
  assert.match(text, /Secrets for this sandbox \(github\)/);
  assert.ok(!/other\.example|openai/.test(JSON.stringify(p)), "another sandbox's rules and secrets stay out");
  assert.match(text, /Published ports .* not copied/);
  assert.match(text, /Global network rules aren't copied/);
  assert.match(text, /Filesystem inside the sandbox .* not copied/);
  assert.equal(planDuplicate(src, { name: "c", rules, copyApproved: false }).afterCreate.length, 1);
  // A snapshot is opt-in and says what it carries.
  const s = planDuplicate(src, { name: "c", snapshotTag: snapshotTag("src", new Date("2026-12-05T10:11:12Z")) });
  assert.equal(s.options.template, "hds-copy-src:20261205t101112");
  assert.equal(s.options.pullNever, true);
  assert.match(s.copied.join(" "), /agent conversation history and any sign-in files/);
});

test("delete: what goes, what stays and what is unknown, honestly", () => {
  const row = { name: "box", lifecycle: "running", registration: { machine: "box", kind: "ssh" }, sessions: { terminals: 2, agents: 1, working: 1 }, workspaces: ["/w/box"] };
  const d = deletePlan(row, { clone: true }, { secrets: [{ scope: "sandbox" }], rules: [{ scope: "sandbox" }, { scope: "global" }] });
  assert.match(d.removes.join(" "), /agent conversation histories/);
  assert.match(d.removes.join(" "), /git fetch sandbox-box/);
  assert.match(d.keeps[0], /Workspace folders on this computer \(1\)/);
  assert.match(d.unknown[0], /1 rule, 1 secret/);
  assert.match(d.herdr, /removed first/);
  assert.match(d.sessions, /2 Herdr terminals \(1 agent, 1 working\)/);
  assert.ok(!/preserved/i.test(JSON.stringify(d)), "never claims histories are preserved");
  assert.deepEqual(removeArgv("box"), ["--no-input", "rm", "--force", "box"]);
  assert.throws(() => removeArgv("-rf"));
});

// ---- against a simulated sbx/hc -------------------------------------------------------------

function world(opts = {}) {
  const w = {
    now: 0, sandboxes: new Map(Object.entries(opts.sandboxes ?? {}).map(([n, s]) => [n, { status: s }])), machines: (opts.machines ?? []).map(m => ({ state: "connected", version: "0.1.23", ...m })),
    calls: [], prompts: [], answers: [...(opts.answers ?? [])], notes: [], store: new Map(), ...opts.flags,
  };
  const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
  w.deps = {
    sbx: async (argv, _timeout, env) => {
      w.calls.push(`sbx ${argv.join(" ")}`);
      if (env) w.envs = [...(w.envs ?? []), env];
      const a = argv.filter(x => x !== "--no-input");
      if (a[0] === "ls") return ok(json([...w.sandboxes].map(([name, s]) => ({ name, status: s.status, agent: "codex", workspaces: [] }))));
      if (a[0] === "create") {
        if (w.createFails) return { code: 1, stdout: "", stderr: "ERROR: failed to run sandbox container" };
        const n = a[a.indexOf("--name") + 1];
        w.sandboxes.set(n, { status: "running" }); // sbx 0.55 starts what it creates (observed live)
        return ok();
      }
      if (a[0] === "template") { w.templates = [...(w.templates ?? []), a[3]]; return ok(); }
      if (a[0] === "policy") return w.policyFails ? { code: 1, stdout: "", stderr: "denied" } : ok();
      if (a[0] === "rm") {
        if (w.rmStays) return ok();
        if (w.sbxRmFails) return { code: 1, stdout: "", stderr: "ERROR: sandbox is running" };
        w.sandboxes.delete(a[a.length - 1]); return ok();
      }
      if (a[0] === "run") { w.sandboxes.get(a[a.indexOf("--name") + 1]).status = "running"; return ok(); }
      if (a[0] === "stop") { w.sandboxes.get(a[1]).status = "stopped"; return ok(); }
      return { code: 1, stdout: "", stderr: "unknown" };
    },
    hc: async argv => {
      w.calls.push(`hc ${argv.join(" ")}`);
      if (argv[1] === "ls") return ok(json({ machines: w.machines.map(m => ({ ...m, id: "id-" + m.name, host: "h" })) }));
      if (argv[1] === "rm") { w.machines = w.machines.filter(m => m.name !== argv[argv.length - 1]); return ok("{}"); }
      if (argv[1] === "add") { const n = argv[argv.indexOf("--name") + 1]; w.machines.push({ name: n, target: `${n}.sbx`, state: "connected", version: "0.1.23" }); return ok("{}"); }
      return { code: 1, stdout: "", stderr: "?" };
    },
    ssh: async argv => ok(`hostname ${argv[1]}\nproxycommand "/usr/bin/sbx" ssh proxy '%n'\nforwardagent no\n`),
    sleep: async ms => { w.now += ms; }, now: () => w.now, progress: () => {},
    confirm: async p => { w.prompts.push(p); return w.answers.length ? w.answers.shift() : true; },
    store: { get: n => w.store.get(n) ?? null, set: (n, r) => w.store.set(n, r), remove: n => w.store.delete(n) },
    note: (n, want) => w.notes.push(`${n}:${want}`),
    caps: {}, flags: { detachFlag: "--detach", noProgress: true }, localHc: "0.1.23",
  };
  return w;
}

test("create: runs sbx create, verifies with sbx ls, then the after-create steps; nothing registered or attached", async () => {
  const w = world({ sandboxes: { src: "stopped" } });
  const n = validateCreate({ name: "new1", agent: "codex", workspaces: [{ host: "/w/new1" }] }, { platform: "linux" }).normalized;
  const steps = [{ argv: ["--no-input", "policy", "allow", "network", "--sandbox", "new1", "a.example"], text: "Allow a.example" }];
  const r = await L.create(w.deps, n, { afterCreate: steps, snapshot: { source: "src", tag: "hds-copy-src:1" } });
  assert.ok(r.ok, r.text);
  assert.deepEqual(w.calls.filter(c => !c.includes(" ls")), [
    "sbx --no-input template save src hds-copy-src:1",
    "sbx --no-input create --no-progress --name new1 -- codex /w/new1",
    "sbx --no-input policy allow network --sandbox new1 a.example",
  ]);
  assert.deepEqual(w.notes, ["new1:create"]);
  assert.match(r.text, /Created new1 \(running\)\. Allow a\.example: done\./);
  assert.ok(!w.calls.some(c => / run |machine add/.test(c)), "never registers or opens a session by itself");
  // Docker snapshots only a stopped sandbox: a running source is refused, never stopped here.
  const busy = world({ sandboxes: { src: "running" } });
  const refused = await L.create(busy.deps, n, { snapshot: { source: "src", tag: "t:1" } });
  assert.equal(refused.ok, false);
  assert.match(refused.text, /src is running/);
  assert.match(JSON.stringify(refused), /only snapshot a stopped sandbox/);
  assert.ok(!busy.calls.some(c => / stop | template /.test(c)));
  // Name taken, sbx failure, failing step.
  assert.match((await L.create(w.deps, n)).text, /already exists/);
  const f = world({ flags: { createFails: true } });
  const bad = await L.create(f.deps, { ...n, name: "x2" });
  assert.equal(bad.ok, false);
  const p = world({ flags: { policyFails: true } });
  const warn = await L.create(p.deps, n, { afterCreate: steps });
  assert.equal(warn.level, "warning");
  assert.match(warn.text, /Allow a\.example: failed \(denied\)/);
});

test("delete: confirmation, Herdr machine forgotten first, verified gone, host folders untouched", async () => {
  const w = world({ sandboxes: { box: "running" }, machines: [{ name: "box", target: "box.sbx" }], answers: [false] });
  const no = await L.remove(w.deps, "box");
  assert.ok(no.cancelled);
  assert.ok(w.sandboxes.has("box") && w.machines.length === 1);
  assert.equal(w.prompts[0].danger, true);
  const r = await L.remove(w.deps, "box");
  assert.ok(r.ok, r.text);
  assert.ok(w.calls.findIndex(c => c.startsWith("hc machine rm")) < w.calls.findIndex(c => c.startsWith("sbx --no-input rm")));
  assert.match(r.text, /Deleted box and removed "box" from Herdr\. Workspace folders on this computer were not touched\./);
  assert.ok(!w.sandboxes.has("box") && !w.machines.length);
  assert.deepEqual(w.notes, ["box:rm"]);
  // sbx says it worked but the sandbox is still there: reported, not claimed.
  const s = world({ sandboxes: { box: "stopped" }, flags: { rmStays: true } });
  const still = await L.remove(s.deps, "box", { skipConfirm: true });
  assert.equal(still.ok, false);
  assert.match(still.text, /still listed/);
  // A failed rm after the forget says how to get back.
  const f = world({ sandboxes: { box: "running" }, machines: [{ name: "box", target: "box.sbx" }], flags: { sbxRmFails: true } });
  assert.match((await L.remove(f.deps, "box", { skipConfirm: true })).text, /removed from Herdr; use Add to Herdr/);
  assert.match((await L.remove(world().deps, "gone", { skipConfirm: true })).text, /no longer exists/);
});

test("panel-made creates and deletes are not reported as external changes", () => {
  const now = 1000;
  const notes = noteRequest(noteRequest([], "new1", "create", now), "box", "rm", now);
  assert.deepEqual(diffStates(new Map([["box", "running"]]), new Map([["new1", "stopped"]]), notes, {}, now + 10), []);
  // Without the notes, both are reported (someone else created or deleted them).
  assert.equal(diffStates(new Map([["box", "running"]]), new Map([["new1", "stopped"]]), [], {}, now + 10).length, 2);
});

const rows = [
  { name: "a", lifecycle: "running", registration: { machine: "a", kind: "ssh" }, connection: "connected", sessions: { working: 1 } },
  { name: "b", lifecycle: "stopped", registration: { kind: "none" } },
  { name: "c", lifecycle: "starting", registration: { kind: "none" } },
  { name: "d", lifecycle: "running", registration: { kind: "none" } },
];

test("bulk: state-aware plan with reasons, one confirmation", () => {
  assert.deepEqual(planBulk("start", ["a", "b", "c", "zz"], rows).skip.map(s => `${s.name}: ${s.reason}`), ["a: already running", "c: it is starting", "zz: it no longer exists"]);
  assert.deepEqual(planBulk("stop", ["a", "b", "d"], rows).run.map(r => r.name), ["a", "d"]);
  assert.equal(skipReason("register", rows[0]), "already connected in Herdr");
  assert.equal(skipReason("unregister", rows[1]), "not in Herdr");
  assert.equal(skipReason("delete", rows[2]), null);
  const c = bulkConfirm("stop", planBulk("stop", ["a", "b", "d"], rows));
  assert.equal(c.title, "Stop 2 sandboxes?");
  assert.match(c.detail, /Skipped: b \(already stopped\)/);
  assert.match(c.detail, /Agents are working or waiting in a/);
  assert.equal(c.danger, true);
  assert.equal(c.confirmLabel, "Stop anyway");
  const del = bulkConfirm("delete", planBulk("delete", ["b"], rows));
  assert.equal(del.danger, true);
  assert.match(del.detail, /Workspace folders on this computer are kept\. This can't be undone/);
  assert.equal(bulkConfirm("start", planBulk("start", ["a"], rows)), null);
});

test("bulk: serial, verified per name, failures kept for retry, cancellable", async () => {
  const state = new Map([["a", "running"], ["d", "running"], ["b", "stopped"]]);
  let active = 0, maxActive = 0;
  const op = async (action, row) => {
    active++; maxActive = Math.max(maxActive, active);
    await new Promise(r => setImmediate(r));
    active--;
    if (row.name === "d") return { ok: false, text: "sbx stop failed" };
    state.set(row.name, "stopped");
    return { ok: true, text: "Stopped." };
  };
  const out = await runBulk("stop", planBulk("stop", ["b", "a", "d"], rows), { op, stateOf: async n => state.get(n) ?? null });
  assert.equal(maxActive, 1);
  assert.deepEqual(out.results.map(r => `${r.name} ${r.outcome} ${r.before}→${r.after}`), ["a done running→stopped", "d failed running→running", "b skipped null→null"]);
  assert.deepEqual(out.failed, ["d"]);
  assert.equal(bulkSummary("stop", out.results), "1 stopped, 1 skipped, 1 failed");
  let n = 0;
  const cancelled = await runBulk("stop", planBulk("stop", ["a", "d"], rows), { op: async () => { n++; return { ok: true }; }, stateOf: async () => "stopped", cancelled: () => n >= 1 });
  assert.equal(n, 1);
  assert.match(cancelled.results[1].text, /cancelled/);
  const thrown = await runBulk("delete", planBulk("delete", ["b"], rows), { op: async () => { throw new Error("boom"); }, stateOf: async () => null });
  assert.equal(thrown.results[0].outcome, "failed");
  assert.equal(thrown.results[0].after, "deleted");
});

// ---- disk sizes (DOCKER_SANDBOXES_ROOT_SIZE / DOCKER_SANDBOXES_DOCKER_SIZE) -------------------

test("disk sizes: parsed as whole m/g/t sizes, normalized for sbx", () => {
  assert.deepEqual(diskSize("30g"), { text: "30g", mib: 30 * 1024 });
  assert.deepEqual(diskSize(" 40 GB "), { text: "40g", mib: 40 * 1024 });
  assert.equal(diskSize("512MiB").text, "512m");
  assert.equal(diskSize("1T").text, "1t");
  for (const bad of ["", "30", "1.5g", "0g", "-5g", "30g; rm -rf /", "30x", "g", "30 g b"]) assert.equal(diskSize(bad), null, bad);
});

test("disk sizes: validated, warned below sbx defaults, refused on Windows, absent when empty", () => {
  const base = { name: "d1", agent: "claude", workspaces: [] };
  const ok = validateCreate({ ...base, rootSize: "40g", dockerSize: "30G" }, { platform: "darwin" });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.normalized.rootSize, "40g");
  assert.equal(ok.normalized.dockerSize, "30g");
  assert.deepEqual(createEnv(ok.normalized), { DOCKER_SANDBOXES_ROOT_SIZE: "40g", DOCKER_SANDBOXES_DOCKER_SIZE: "30g" });
  assert.match(createSummary(ok.normalized).join("\n"), /Disks: 40g disk, 30g Docker disk/);
  const none = validateCreate(base, { platform: "linux" });
  assert.equal(none.normalized.rootSize, null);
  assert.deepEqual(createEnv(none.normalized), {});
  assert.doesNotMatch(createSummary(none.normalized).join("\n"), /Disks/);
  const fields = r => r.errors.map(e => e.field);
  assert.deepEqual(fields(validateCreate({ ...base, dockerSize: "256m" }, { platform: "linux" })), ["dockerSize"]);
  assert.deepEqual(fields(validateCreate({ ...base, rootSize: "512m" }, { platform: "linux" })), ["rootSize"]);
  assert.deepEqual(fields(validateCreate({ ...base, rootSize: "lots" }, { platform: "linux" })), ["rootSize"]);
  assert.deepEqual(fields(validateCreate({ ...base, dockerSize: "30g" }, { platform: "win32" })), ["dockerSize"]);
  const small = validateCreate({ ...base, dockerSize: "5g" }, { platform: "linux" });
  assert.deepEqual(small.errors, []);
  assert.match(small.warnings.map(w => w.text).join(" "), /smaller than sbx's default \(10g\)/);
});

test("disk sizes: envPairs allows only the two variables with normalized values", () => {
  assert.deepEqual(envPairs({ DOCKER_SANDBOXES_DOCKER_SIZE: "30g" }), ["DOCKER_SANDBOXES_DOCKER_SIZE=30g"]);
  assert.deepEqual(envPairs(null), []);
  assert.throws(() => envPairs({ PATH: "/tmp" }));
  assert.throws(() => envPairs({ DOCKER_SANDBOXES_DOCKER_SIZE: "30g x=1" }));
  assert.throws(() => envPairs({ DOCKER_SANDBOXES_ROOT_SIZE: "40 GB" }));
});

test("disk sizes: create passes them to sbx create only, never in argv", async () => {
  const w = world({});
  const n = validateCreate({ name: "big1", agent: "claude", workspaces: [], dockerSize: "30g" }, { platform: "linux" }).normalized;
  const r = await L.create(w.deps, n);
  assert.ok(r.ok, r.text);
  assert.deepEqual(w.envs, [{ DOCKER_SANDBOXES_DOCKER_SIZE: "30g" }]);
  assert.ok(!w.calls.some(c => /30g|DOCKER_SANDBOXES/.test(c)), w.calls.join("\n"));
  const plain = world({});
  await L.create(plain.deps, validateCreate({ name: "small1", agent: "claude", workspaces: [] }, { platform: "linux" }).normalized);
  assert.equal(plain.envs, undefined);
});

test("disk sizes: duplicate says they aren't copied", () => {
  const src = parseInspect({ name: "src", agent: "claude", host_mounts: [] });
  assert.match(planDuplicate(src, { name: "src-copy" }).notCopied.join(" "), /Disk sizes: sbx doesn't report them/);
  assert.match(planDuplicate(src, { name: "src-copy", snapshotTag: "t:1" }).notCopied.join(" "), /empty Docker disk/);
});
