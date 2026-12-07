// Mocked integration tests: the real lifecycle code against a simulated sbx,
// hc and ssh. The simulation reproduces the reconnection problem: while a
// stopped sandbox is still a Herdr machine, Core redials it (every 30 s,
// observed with hc 0.1.23) and the dial starts it again.
import assert from "node:assert/strict";
import test from "node:test";
import * as L from "../mods/docker-sbx/lib/lifecycle.js";
import { detectCapabilities } from "../mods/docker-sbx/lib/caps.js";
import { TIMEOUTS } from "../mods/docker-sbx/lib/platform.js";

const json = v => JSON.stringify(v);
const err = (kind, message) => ({ code: 1, stdout: "", stderr: json({ error: { kind, message, hint: "" } }) });

function world(opts = {}) {
  const w = {
    now: 1_000_000,
    sandboxes: new Map(Object.entries(opts.sandboxes ?? { box: "running" }).map(([n, s]) => [n, { status: s }])),
    machines: (opts.machines ?? []).map(m => ({ state: "connected", version: "0.1.23", via: false, session: null, ...m })),
    sshConfigured: opts.sshConfigured ?? true,
    remoteHc: new Set(opts.remoteHc ?? ["box"]),
    redialWakes: opts.redialWakes ?? true,
    calls: [], prompts: [], answers: [...(opts.answers ?? [])], progress: [],
    store: new Map(Object.entries(opts.store ?? {})), created: [], ...opts.flags,
  };
  // The in-sandbox environment script is long: log it as "sbx exec <n> hds-env <mode>".
  const call = (tool, argv) => w.calls.push(argv.includes("hds-env") ? `${tool} exec ${argv[1]} hds-env ${argv[argv.length - 1]}` : `${tool} ${argv.join(" ")}`);
  // Herdr Core in a sandbox starts over SSH ("login" environment) until refreshed ("docker").
  w.coreEnv = new Map(Object.entries(opts.coreEnv ?? {}));
  const side = (p, st) => st === "docker"
    ? `${p}.core=20\n${p}.match=9\n${p}.missing=\n${p}.differs=\n${p}.extra=\n${p}.other=\n${p}.state=docker\n`
    : `${p}.core=10\n${p}.match=1\n${p}.missing=BASH_ENV CODEX_HOME HTTPS_PROXY HTTP_PROXY SSL_CERT_FILE http_proxy https_proxy\n${p}.differs=\n${p}.extra=\n${p}.other=PATH\n${p}.state=login\n`;
  const stateOf = n => w.sandboxes.get(n)?.status;
  const refreshMachines = () => {
    for (const m of w.machines) {
      const n = m.via ? (/exec -i (\S+)/.exec(m.target) ?? [])[1] : m.target.replace(/\.sbx$/, "");
      m.state = stateOf(n) === "running" ? "connected" : "unreachable";
    }
  };
  w.deps = {
    sbx: async argv => {
      call("sbx", argv);
      if (w.sbxMissing) throw new Error("No such file or directory (os error 2)");
      const a = argv.filter(x => x !== "--no-input");
      if (a[0] === "ls") return { code: 0, stdout: json([...w.sandboxes].map(([name, s]) => ({ name, status: s.status, agent: "codex", workspaces: [`/w/${name}`] }))), stderr: "" };
      if (a[0] === "run") {
        const n = a[a.indexOf("--name") + 1];
        if (!w.sandboxes.has(n)) { w.created.push(n); return { code: 0, stdout: "", stderr: "" }; }
        w.sandboxes.get(n).status = "running"; refreshMachines();
        return { code: 0, stdout: "", stderr: "" };
      }
      if (a[0] === "stop") {
        if (w.stopFails) return { code: 1, stdout: "", stderr: "error: failed to stop sandbox" };
        w.sandboxes.get(a[1]).status = "stopped"; w.coreEnv.delete(a[1]); refreshMachines();
        return { code: 0, stdout: "", stderr: "" };
      }
      if (a[0] === "setup") { w.sshConfigured = true; return { code: 0, stdout: "", stderr: "" }; }
      if (a[0] === "exec" && a.includes("hds-env")) {
        const n = a[1], mode = a[a.length - 1];
        if (stateOf(n) !== "running") { w.execWokeStopped = true; w.sandboxes.get(n).status = "running"; }
        if (w.envExecFails) return { code: 1, stdout: "", stderr: "exec failed" };
        const st = w.coreEnv.get(n) ?? "login";
        const head = "hds_env=1\nmode=" + mode + "\nuser=agent\n" + side("before", st);
        if (st === "docker") return { code: 0, stdout: head + "result=ok\nend=ok\n", stderr: "" };
        if (mode !== "refresh") return { code: 0, stdout: head + "result=differs\nend=ok\n", stderr: "" };
        if (w.freshFails) return { code: 0, stdout: head + "refresh=failed: hc: unknown flag --fresh\n" + side("after", "login") + "result=still-differs\nend=ok\n", stderr: "" };
        w.coreEnv.set(n, "docker");
        return { code: 0, stdout: head + "refresh=ok\n" + side("after", "docker") + "result=refreshed\nend=ok\n", stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "unknown command" };
    },
    hc: async argv => {
      call("hc", argv);
      const [, sub] = argv;
      if (sub === "ls") return { code: 0, stdout: json({ machines: w.machines.map(m => ({ ...m, id: "id-" + m.name, host: "h" })) }), stderr: "" };
      if (sub === "rm") {
        const n = argv[argv.length - 1];
        if (w.rmFails) return err("not_found", "no such machine");
        w.machines = w.machines.filter(m => m.name !== n);
        return { code: 0, stdout: json({ removed: n }), stderr: "" };
      }
      if (sub === "add") {
        if (w.addHangs) throw new Error("timed out after 150000 ms");
        const name = argv[argv.indexOf("--name") + 1];
        const via = argv.includes("--via") ? argv[argv.indexOf("--via") + 1] : null;
        const target = via ?? argv[argv.length - 1];
        const sandbox = via ? (/exec -i (\S+)/.exec(via) ?? [])[1] : target.replace(/\.sbx$/, "");
        if (w.machines.some(m => m.name === name)) return err("name_taken", `"${name}" is already a machine here`);
        if (stateOf(sandbox) !== "running") return err("unreachable", "cannot reach");
        if (!via && !w.sshConfigured) return err("unreachable", `ssh: Could not resolve hostname ${target}`);
        if (!w.remoteHc.has(sandbox)) {
          if (!argv.includes("--install")) return err("hc_missing", `hc is not installed on ${target}`);
          w.remoteHc.add(sandbox);
        }
        w.machines.push({ name, target, via: !!via, state: "connected", version: "0.1.23", session: null });
        return { code: 0, stdout: json({ name, target }), stderr: "" };
      }
      if (sub === "update") { const m = w.machines.find(x => x.name === argv[argv.length - 1]); m.version = "0.1.23"; return { code: 0, stdout: "{}", stderr: "" }; }
      return { code: 1, stdout: "", stderr: "?" };
    },
    ssh: async argv => {
      call("ssh", argv);
      return { code: 0, stdout: w.sshConfigured ? `hostname ${argv[1]}\nproxycommand "/usr/bin/sbx" ssh proxy '%n'\nforwardagent ${w.forwardAgent ? "yes" : "no"}\n` : `hostname ${argv[1]}\nproxycommand none\n`, stderr: "" };
    },
    sleep: async ms => {
      w.now += ms;
      // Herdr Core's redial: a registered machine whose sandbox is stopped gets dialed, which starts it.
      if (w.redialWakes) {
        for (const m of w.machines) {
          const n = m.via ? (/exec -i (\S+)/.exec(m.target) ?? [])[1] : m.target.replace(/\.sbx$/, "");
          if (stateOf(n) === "stopped") { w.sandboxes.get(n).status = "running"; w.calls.push(`redial ${m.name} woke ${n}`); }
        }
        refreshMachines();
      }
      if (w.externalStartAt && w.now >= w.externalStartAt) { w.sandboxes.get("box").status = "running"; w.externalStartAt = null; }
    },
    now: () => w.now,
    progress: t => w.progress.push(t),
    confirm: async p => { w.prompts.push(p); return w.answers.length ? w.answers.shift() : true; },
    store: { get: n => w.store.get(n) ?? null, set: (n, r) => w.store.set(n, r), remove: n => w.store.delete(n) },
    note: () => {},
    caps: detectCapabilities({ sbx: "Sandbox Commands:\n  ls    l\n  stop    s\n  run    r\n  setup    s\n  diagnose    d\n", sbxRun: "--detach", sbxSetupSsh: "x", hcMachine: "Commands:\n  add  a\n  ls  l\n  rm  r\n  update  u\n  login  l\n", hcMachineAdd: "--install" }).caps,
    flags: { detachFlag: "--detach", noProgress: false },
    localHc: "0.1.23",
  };
  return w;
}
const idx = (w, s) => w.calls.findIndex(c => c.startsWith(s));

test("register: SSH setup and remote core install, each after confirmation", async () => {
  const w = world({ sshConfigured: false, remoteHc: [] });
  const r = await L.register(w.deps, "box");
  assert.ok(r.ok, r.text);
  assert.match(r.text, /Added box to Herdr as "box" \(connected, Herdr Core 0\.1\.23\)/);
  assert.deepEqual(w.prompts.map(p => p.title), ["Set up SSH access to sandboxes?", "Install Herdr Core in box?"]);
  assert.ok(idx(w, "sbx --no-input setup ssh") < idx(w, "hc machine add"));
  assert.ok(w.calls.includes("hc machine add --json --name box box.sbx"));
  assert.ok(w.calls.includes("hc machine add --json --name box --install box.sbx"));
  assert.equal(w.machines.length, 1);
  // Idempotent: a second run adds nothing.
  const n = w.calls.length;
  const again = await L.register(w.deps, "box");
  assert.match(again.text, /already in Herdr/);
  assert.ok(!w.calls.slice(n).some(c => c.startsWith("hc machine add")));
  assert.equal(w.machines.length, 1);
});

test("register: declining changes nothing; conflicts are reported, never overwritten", async () => {
  const w = world({ sshConfigured: false, answers: [false] });
  const r = await L.register(w.deps, "box");
  assert.ok(r.cancelled);
  assert.ok(!w.calls.some(c => c.includes("setup ssh") || c.startsWith("hc machine add")));
  const c = world({ machines: [{ name: "box", target: "me@elsewhere" }] });
  const rc = await L.register(c.deps, "box");
  assert.equal(rc.diagnostic.code, "name-conflict");
  assert.ok(!c.calls.some(x => x.startsWith("hc machine add") || x.startsWith("hc machine rm")));
  assert.deepEqual(c.machines.map(m => m.target), ["me@elsewhere"]);
});

test("register: a stopped sandbox is started only after confirmation, with run --detach", async () => {
  const w = world({ sandboxes: { box: "stopped" }, redialWakes: false });
  const r = await L.register(w.deps, "box");
  assert.ok(r.ok, r.text);
  assert.equal(w.prompts[0].title, "Start box?");
  assert.ok(w.calls.includes("sbx --no-input run --detach --name box"));
  const d = world({ sandboxes: { box: "stopped" }, answers: [false] });
  assert.ok((await L.register(d.deps, "box")).cancelled);
  assert.ok(!d.calls.some(c => c.includes(" run ")));
});

test("register: SSH agent forwarding is flagged before connecting", async () => {
  const w = world({ flags: { forwardAgent: true }, answers: [false] });
  const r = await L.register(w.deps, "box");
  assert.ok(r.cancelled);
  assert.match(w.prompts[0].detail, /agent forwarding is on/);
  assert.ok(w.prompts[0].danger);
});

test("stop: forget first, verify stopped, survive Core's redials, keep the record", async () => {
  const w = world({ machines: [{ name: "box", target: "box.sbx" }] });
  const r = await L.stop(w.deps, "box", { sessions: { terminals: 3, agents: 2, working: 1, blocked: 0 } });
  assert.ok(r.ok, r.text);
  assert.match(r.text, /stayed stopped for 90 s/);
  assert.equal(w.sandboxes.get("box").status, "stopped");
  assert.ok(idx(w, "hc machine rm --json box") < idx(w, "sbx --no-input stop box"), "machine removed before the stop");
  assert.ok(!w.calls.some(c => c.startsWith("redial")));
  assert.equal(w.calls.filter(c => c === "sbx --no-input stop box").length, 1);
  const p = w.prompts[0];
  assert.equal(p.title, "Stop box?");
  assert.match(p.detail, /1 agent is working/);
  assert.match(p.detail, /removes it from Herdr first/);
  assert.match(p.detail, /histories stay/);
  assert.equal(p.confirmLabel, "Stop anyway");
  const rec = w.store.get("box");
  assert.deepEqual(rec.machine, { name: "box", target: "box.sbx", via: false, session: null });
  assert.ok(rec.stoppedAt);
  assert.ok(w.progress.some(t => /Watching for an unintended restart/.test(t)));
});

test("control: a naive stop (machine kept) is woken by the redial; reported once, not re-stopped", async () => {
  const w = world({ machines: [{ name: "box", target: "box.sbx" }] });
  // Simulate stopping without the mod's coordination: the machine stays registered.
  await w.deps.sbx(["--no-input", "stop", "box"]);
  await w.deps.sleep(30_000);
  assert.equal(w.sandboxes.get("box").status, "running", "the simulated Core redial restarts it");
  // An external restart during the mod's own watch:
  const x = world({ machines: [], redialWakes: false, flags: { externalStartAt: 1_000_000 + 20_000 } });
  const r = await L.stop(x.deps, "box", { skipConfirm: true });
  assert.equal(r.level, "warning");
  assert.ok(r.restartedAfterStop);
  assert.match(r.text, /started again \d+ s later, outside this panel/);
  assert.match(r.text, /It was not stopped again/);
  assert.equal(x.calls.filter(c => c === "sbx --no-input stop box").length, 1);
});

test("stop: a failed stop rolls the registration back; a failed forget stops nothing", async () => {
  const w = world({ machines: [{ name: "box", target: "box.sbx" }], flags: { stopFails: true } });
  const r = await L.stop(w.deps, "box", { skipConfirm: true });
  assert.equal(r.ok, false);
  assert.match(r.text, /was added back to Herdr/);
  assert.deepEqual(w.machines.map(m => m.name), ["box"]);
  assert.equal(w.store.get("box"), undefined);
  const f = world({ machines: [{ name: "box", target: "box.sbx" }], flags: { rmFails: true } });
  const rf = await L.stop(f.deps, "box", { skipConfirm: true });
  assert.match(rf.text, /box was not stopped/);
  assert.ok(!f.calls.some(c => c.includes(" stop box")));
  assert.equal(f.store.get("box"), undefined);
  const d = world({ machines: [{ name: "box", target: "box.sbx" }], answers: [false] });
  assert.ok((await L.stop(d.deps, "box")).cancelled);
  assert.ok(!d.calls.some(c => c.includes("machine rm") || c.includes(" stop ")));
  // Not in Herdr, no visible sessions: still asked (agents outside Herdr are invisible).
  const u = world({ answers: [false] });
  assert.ok((await L.stop(u.deps, "box")).cancelled);
  assert.match(u.prompts[0].detail, /including an agent started outside Herdr/);
  assert.ok(!u.calls.some(c => c.includes(" stop ")));
});

test("start: restores the exact registration and clears the record", async () => {
  const w = world({ sandboxes: { box: "stopped" }, redialWakes: false, store: { box: { machine: { name: "box", target: "box.sbx", via: false, session: null } } } });
  const r = await L.start(w.deps, "box");
  assert.ok(r.ok, r.text);
  assert.match(r.text, /back in Herdr as "box"/);
  assert.ok(idx(w, "sbx --no-input run --detach --name box") < idx(w, "hc machine add --json --name box box.sbx"));
  assert.equal(w.store.get("box"), undefined);
  assert.equal(w.machines[0].state, "connected");
  // Without a record, start doesn't register on its own.
  const u = world({ sandboxes: { box: "stopped" }, redialWakes: false });
  assert.match((await L.start(u.deps, "box")).text, /isn't in Herdr; use Add to Herdr/);
  assert.ok(!u.calls.some(c => c.startsWith("hc machine add")));
});

test("start: never runs `sbx run --name` for a missing sandbox; name clashes keep the record", async () => {
  const w = world({ sandboxes: {} });
  const r = await L.start(w.deps, "box");
  assert.equal(r.diagnostic.code, "sbx-missing-sandbox");
  assert.ok(!w.calls.some(c => c.includes(" run ")));
  assert.deepEqual(w.created, []);
  const c = world({ sandboxes: { box: "stopped" }, redialWakes: false, machines: [{ name: "box", target: "me@vps" }],
    store: { box: { machine: { name: "box", target: "box.sbx", via: false } } } });
  const rc = await L.start(c.deps, "box");
  assert.equal(rc.diagnostic.code, "name-conflict");
  assert.ok(c.store.get("box"));
  assert.deepEqual(c.machines.map(m => m.target), ["me@vps"]);
});

test("restart: one confirmation, stop then start, registration restored", async () => {
  const w = world({ machines: [{ name: "box", target: "box.sbx" }] });
  const r = await L.restart(w.deps, "box", { sessions: { terminals: 1, agents: 0 } });
  assert.ok(r.ok, r.text);
  assert.equal(w.prompts.length, 1);
  assert.ok(idx(w, "hc machine rm") < idx(w, "sbx --no-input stop box"));
  assert.ok(idx(w, "sbx --no-input stop box") < idx(w, "sbx --no-input run"));
  assert.deepEqual(w.machines.map(m => [m.name, m.target, m.state]), [["box", "box.sbx", "connected"]]);
});

test("unregister and stale registrations need confirmation", async () => {
  const w = world({ machines: [{ name: "box", target: "box.sbx" }], answers: [false, true] });
  assert.ok((await L.unregister(w.deps, "box")).cancelled);
  assert.equal(w.machines.length, 1);
  const r = await L.unregister(w.deps, "box");
  assert.ok(r.ok);
  assert.equal(w.machines.length, 0);
  assert.match(w.prompts[0].detail, /keep running there/);
  const s = world({ machines: [{ name: "gone", target: "gone.sbx" }] });
  assert.ok((await L.forgetStale(s.deps, "gone")).ok);
  assert.equal(s.prompts[0].danger, true);
});

test("repair: a --via sbx exec registration switches to SSH; an old core is updated", async () => {
  const w = world({ machines: [{ name: "box", target: "sbx exec -i box sh -c", via: true }] });
  const r = await L.repair(w.deps, "box");
  assert.ok(r.ok, r.text);
  assert.match(w.prompts[0].detail, /starts a stopped sandbox for every exec/);
  assert.deepEqual(w.machines.map(m => [m.name, m.target, m.via]), [["box", "box.sbx", false]]);
  assert.equal(w.store.get("box"), undefined);
  const o = world({ machines: [{ name: "box", target: "box.sbx", version: "0.1.9" }] });
  const ro = await L.repair(o.deps, "box");
  assert.ok(ro.ok, ro.text);
  assert.ok(o.calls.includes("hc machine update --json box"));
  const n = world({ machines: [{ name: "box", target: "box.sbx" }] });
  // First repair gives the login-started core Docker's environment; the second finds nothing to do.
  const first = await L.repair(n.deps, "box");
  assert.ok(first.ok && /now uses Docker's environment/.test(first.text), first.text);
  assert.match((await L.repair(n.deps, "box")).text, /Nothing to repair/);
});

test("bounded failures: hanging add, missing sbx, unreachable after start", async () => {
  const w = world({ flags: { addHangs: true } });
  const r = await L.register(w.deps, "box");
  assert.equal(r.diagnostic.code, "ssh-timeout");
  const m = world({ flags: { sbxMissing: true } });
  assert.equal((await L.register(m.deps, "box")).diagnostic.code, "sbx-not-found");
  assert.equal((await L.stop(m.deps, "box")).diagnostic.code, "sbx-not-found");
  // Waiting for a connection ends: the fake clock passes TIMEOUTS.connect.
  const u = world({ machines: [{ name: "box", target: "box.sbx", state: "unreachable" }], redialWakes: false });
  u.deps.hc = (orig => async argv => { const res = await orig(argv); if (argv[1] === "ls") { const d = JSON.parse(res.stdout); d.machines.forEach(x => (x.state = "unreachable")); res.stdout = JSON.stringify(d); } return res; })(u.deps.hc);
  const t0 = u.now;
  const ru = await L.start(u.deps, "box");
  assert.equal(ru.diagnostic.code, "machine-unreachable");
  assert.ok(u.now - t0 >= TIMEOUTS.connect && u.now - t0 < TIMEOUTS.connect + 10_000);
});

// ---- Herdr Core in the sandbox gets Docker's environment ----------------

test("register: after connecting, the sandbox's core is given Docker's environment (once)", async () => {
  const w = world({ sandboxes: { box: "running" } });
  const r = await L.register(w.deps, "box");
  assert.ok(r.ok, r.text);
  assert.match(r.text, /Added box to Herdr.*now uses Docker's environment for new terminals \(it was missing BASH_ENV, CODEX_HOME, HTTPS_PROXY/);
  assert.ok(idx(w, "hc machine add") < idx(w, "sbx exec box hds-env refresh"), w.calls.join("\n"));
  const again = await L.register(w.deps, "box");
  assert.match(again.text, /already in Herdr/);
  assert.doesNotMatch(again.text, /now uses/, "no second restart when nothing differs");
  assert.equal(w.calls.filter(c => c === "sbx exec box hds-env refresh").length, 2);
});

test("freshness: a stop/start gives a new core, which is checked and refreshed again", async () => {
  const w = world({ machines: [{ name: "box", target: "box.sbx" }], coreEnv: { box: "docker" } });
  assert.ok((await L.stop(w.deps, "box")).ok);
  assert.equal(w.calls.filter(c => c.includes("hds-env")).length, 0, "nothing runs in a stopping or stopped sandbox");
  const s = await L.start(w.deps, "box");
  assert.ok(s.ok, s.text);
  assert.match(s.text, /back in Herdr.*now uses Docker's environment/);
  assert.equal(w.coreEnv.get("box"), "docker");
  assert.ok(!w.execWokeStopped, "sbx exec never ran against a stopped sandbox");
});

test("environment failures never break the connection, and say what to do", async () => {
  const f = world({ flags: { freshFails: true } });
  const r = await L.register(f.deps, "box");
  assert.ok(r.ok);
  assert.equal(r.level, "warning");
  assert.match(r.text, /still runs without Docker's environment.*unknown flag --fresh.*401.*Open with sbx run/);
  const e = world({ flags: { envExecFails: true } });
  const re = await L.register(e.deps, "box");
  assert.ok(re.ok);
  assert.equal(re.level, "warning");
  assert.match(re.text, /Couldn't check Herdr's environment/);
  const p = world({ machines: [{ name: "box", target: "box.sbx" }] });
  const out = await L.prepareEnv(p.deps, "box");
  assert.ok(out.ok && out.changed);
  const rec = [];
  p.deps.recordEnv = (n, o) => rec.push([n, o.ok, o.changed]);
  await L.prepareEnv(p.deps, "box");
  assert.deepEqual(rec, [["box", true, false]]);
});
