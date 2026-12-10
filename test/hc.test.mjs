import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import {
  compareVersions, hcArgs, isSbxExecVia, machineForSandbox, parseHcError, parseHcVersion, parseMachines, parseTerminals, sandboxOfTarget, terminalsOn,
} from "../mods/docker-sbx/lib/hc.js";

const fx = new URL("./fixtures/hc/0.1.23/", import.meta.url);
const read = f => readFileSync(new URL(f, fx), "utf8");

test("registration uses the standard SSH endpoint and structured argv", () => {
  assert.deepEqual(hcArgs.add("demo1"), ["machine", "add", "--json", "--name", "demo1", "demo1.sbx"]);
  assert.deepEqual(hcArgs.add("demo1", { install: true }), ["machine", "add", "--json", "--name", "demo1", "--install", "demo1.sbx"]);
  assert.throws(() => hcArgs.add("x --via evil"), /valid sandbox name/);
  assert.deepEqual(hcArgs.remove("demo1"), ["machine", "rm", "--json", "demo1"]);
  assert.deepEqual(hcArgs.update("demo1"), ["machine", "update", "--json", "demo1"]);
  for (const bad of ["", "-x", "a b", "a/b", "x\n"]) assert.throws(() => hcArgs.remove(bad), /machine name/, bad);
  // Every flag used is in the captured help.
  const help = read("machine_add_help.txt");
  for (const flag of ["--json", "--name", "--install", "--via", "--session"]) assert.ok(help.includes(flag), flag);
});

test("re-adding restores exactly the removed registration (ssh or --via)", () => {
  assert.deepEqual(hcArgs.readd({ name: "demo1", target: "demo1.sbx" }), ["machine", "add", "--json", "--name", "demo1", "demo1.sbx"]);
  assert.deepEqual(hcArgs.readd({ name: "w", target: "sbx.exe exec -i w sh -c", via: true }),
    ["machine", "add", "--json", "--name", "w", "--via", "sbx.exe exec -i w sh -c"]);
  assert.deepEqual(hcArgs.readd({ name: "d", target: "d.sbx", session: "work" }), ["machine", "add", "--json", "--name", "d", "--session", "work", "d.sbx"]);
  assert.throws(() => hcArgs.readd({ name: "d", target: "-oProxyCommand=x" }), /target/);
  assert.throws(() => hcArgs.readd({ name: "d", target: "a\nb" }), /target/);
});

test("machine records (captured hc 0.1.23) and sandbox matching", () => {
  const live = parseMachines(read("machine_ls_unreachable.json"));
  const down = live.find(m => m.name === "simbox");
  assert.equal(down.state, "unreachable");
  assert.match(down.why, /simulated: sandbox stopped/);
  assert.ok(down.sinceMs > 0 && down.via && down.id);
  assert.equal(parseMachines(read("machine_ls_connected_via.json")).find(m => m.name === "simbox2").state, "connected");

  const m = parseMachines(JSON.stringify({ machines: [
    { name: "demo1", target: "demo1.sbx", via: false, state: "connected", version: "0.1.23", id: "a", host: "demo1" },
    { name: "win", target: "sbx.exe exec -i demo2 sh -c", via: true, state: "unreachable", id: "b", host: "demo2" },
    { name: "demo4", target: "me@10.0.0.7", via: false, state: "connected", id: "c", host: "vps" },
    { name: "demo5x", target: "user@demo5.sbx", via: false, state: "connected", id: "d", host: "x" },
  ] }));
  assert.equal(machineForSandbox(m, "demo1").match, "ssh-target");
  assert.equal(machineForSandbox(m, "demo2").match, "via-sbx-exec");
  assert.equal(machineForSandbox(m, "demo4").match, "name-other-target");
  assert.equal(machineForSandbox(m, "demo5").machine.name, "demo5x");
  assert.equal(machineForSandbox(m, "demo3"), null);
  assert.deepEqual(parseMachines('{"machines":[]}'), []);
  assert.deepEqual(parseMachines(""), []);
});

test("sbx exec transports are recognized (they start stopped sandboxes)", () => {
  const via = target => ({ via: true, target });
  assert.ok(isSbxExecVia(via("sbx.exe exec -i demo2 sh -c"), "demo2"));
  assert.ok(isSbxExecVia(via('"C:\\Program Files\\Docker\\sbx.exe" exec -i demo2 sh -c'), "demo2"));
  assert.ok(isSbxExecVia(via("/usr/bin/sbx --no-input exec -i demo2 sh -c"), "demo2"));
  assert.ok(!isSbxExecVia(via("sbx.exe exec -i demo22 sh -c"), "demo2"));
  assert.ok(!isSbxExecVia(via("ssh -p 2222 me@host"), "demo2"));
  assert.ok(!isSbxExecVia({ via: false, target: "sbx exec demo2" }, "demo2"));
});

test("hc errors, versions and terminal addresses", () => {
  assert.deepEqual(parseHcError(read("machine_add_name_taken.json")).kind, "name_taken");
  assert.equal(parseHcError("", read("machine_add_already_added.json")).kind, "already_added");
  assert.equal(parseHcError(read("machine_add_hc_missing.json")).kind, "hc_missing");
  const u = parseHcError(read("machine_add_unreachable_ssh.json"));
  assert.equal(u.kind, "unreachable");
  assert.match(u.message, /Could not resolve hostname/);
  assert.deepEqual(parseHcError("plain failure"), { kind: "unknown", message: "plain failure", hint: "" });
  assert.equal(parseHcError("", ""), null);
  assert.equal(parseHcVersion(read("version.txt")), "0.1.23");
  assert.equal(compareVersions("0.1.9", "0.1.23"), -1);
  assert.equal(compareVersions("v0.55.0", "0.54.1"), 1);
  assert.equal(compareVersions("0.1.23", "0.1.23"), 0);
  assert.equal(compareVersions("dev", "0.1.0"), null);
  const terms = parseTerminals(read("ls_json.json"));
  assert.ok(terms.length >= 2);
  assert.ok(terminalsOn(terms, "simbox2").every(t => t.address.startsWith("simbox2/")));
  assert.equal(terminalsOn(terms, "simbox").length, terms.filter(t => t.address.startsWith("simbox/")).length);
  assert.equal(sandboxOfTarget("demo1.sbx"), "demo1");
  assert.equal(sandboxOfTarget("me@a.b.sbx"), "a.b");
  assert.equal(sandboxOfTarget("vps"), null);
});

test("hc fixtures are sanitized", () => {
  for (const f of readdirSync(fx)) {
    const t = read(f);
    assert.ok(!/\/tmp\/[^"\s]*\/s\/[0-9]+\/|scratchpad|\/home\/(?!user\b)[a-z]/.test(t), f);
  }
});

test("Herdr machine names from sandbox names (hc 0.1.23 accepts 1-32 of a-z 0-9 - _ ., not id-shaped)", async () => {
  const H = await import("../mods/docker-sbx/lib/hc.js");
  assert.equal(H.machineNameFor("my-sandbox"), "my-sandbox");
  assert.equal(H.machineNameFor("claude-M8B-Backtester-claude"), "claude-m8b-backtester-claude");
  assert.equal(H.machineNameFor("a.b.c"), "a.b.c");
  const long = "claude-" + "x".repeat(50);
  const ln = H.machineNameFor(long);
  assert.ok(H.validHcName(ln) && ln.length <= 32 && ln.startsWith("claude-xxx"), ln);
  assert.equal(H.machineNameFor(long), ln, "stable");
  assert.notEqual(H.machineNameFor(long + "y"), ln, "different names, different tags");
  const id = H.machineNameFor("t7");
  assert.ok(H.validHcName(id) && id !== "t7", id);
  // taken by another machine: Foo and foo are different sandboxes
  const other = H.machineNameFor("Foo-Bar", ["foo-bar"]);
  assert.ok(H.validHcName(other) && other !== "foo-bar" && other.startsWith("foo-bar-"), other);
  for (const n of ["claude-M8B-Backtester-claude", long, "t7", "A1", "x.y-Z"]) assert.ok(H.validHcName(H.machineNameFor(n)), n);
  assert.equal(H.validHcName("Upper"), false);
  assert.equal(H.validHcName("a".repeat(33)), false);
});

test("hc machine add: valid machine name, exact sandbox in the target", async () => {
  const H = await import("../mods/docker-sbx/lib/hc.js");
  assert.deepEqual(H.hcArgs.add("claude-M8B-Backtester-claude"),
    ["machine", "add", "--json", "--name", "claude-m8b-backtester-claude", "claude-M8B-Backtester-claude.sbx"]);
  assert.deepEqual(H.hcArgs.add("s1", { machine: "s1-x", install: true }), ["machine", "add", "--json", "--name", "s1-x", "--install", "s1.sbx"]);
  assert.throws(() => H.hcArgs.add("s1", { machine: "Bad" }));
  const found = H.machineForSandbox([{ name: "claude-m8b-backtester-claude", target: "claude-M8B-Backtester-claude.sbx", via: false }], "claude-M8B-Backtester-claude");
  assert.equal(found?.match, "ssh-target");
});
