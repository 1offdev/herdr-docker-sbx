// MCP (0.3.0, phase 4): shapes and behaviour captured live with sbx 0.55 (live-mcp-log.txt).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { addArgv, authArgv, loadArgv, loadedMap, parseMcpInspect, parseMcpList, redactArgv, removeArgv, removePlan, statusText, unloadArgv } from "../mods/docker-sbx/lib/mcp.js";
import { parseInspect } from "../mods/docker-sbx/lib/create.js";

const fx = n => readFileSync(new URL(`./fixtures/sbx-0.55-json/${n}`, import.meta.url), "utf8");

test("mcp ls: the Docker account (signed_in_as) is never kept", () => {
  const [s] = parseMcpList(fx("mcp-ls.json"));
  assert.deepEqual(s, { name: "hds-test-echo", transport: "local stdio", status: "ready", type: "local", gateway: { name: "LOCAL", local: true, operator: "managed by you" }, detail: null });
  assert.doesNotMatch(JSON.stringify(parseMcpList(fx("mcp-ls.json").replace("<docker-account>", "someone@example.com"))), /someone|signed_in/);
  assert.equal(statusText(s), "Ready · local stdio · runs on this computer, managed by you");
});

test("mcp inspect: command shown with credentials masked; header values never kept", () => {
  const fakeKey = ["sk", "ant", "0123456789abcdefghij"].join("-"); // built here so no key-shaped literal ships
  assert.deepEqual(parseMcpInspect(fx("mcp-inspect-local.json")).command, ["/bin/true"]);
  const i = parseMcpInspect({ name: "x", type: "remote", url: "https://mcp.example.com/mcp?api_key=abc123456", headers: ["Authorization: Bearer abcdefghijklmnop", "Accept: x"], command: ["srv", "--token", "abc123", `--api-key=${fakeKey}`, "plain"] });
  assert.equal(i.url, "https://mcp.example.com/mcp?…");
  assert.deepEqual(i.headerNames, ["Authorization", "Accept"]);
  assert.deepEqual(i.command, ["srv", "--token", "••••••", "--api-key=••••••", "plain"]);
  assert.doesNotMatch(JSON.stringify(i), /abc123|abcdefghij|sk-ant/);
  assert.deepEqual(redactArgv(["--password", "x", "y"]), ["--password", "••••••", "y"]);
});

test("loaded servers come from each sandbox's inspect; removed registrations show as dangling", () => {
  const sbx = parseInspect(JSON.parse(fx("inspect-mcp-loaded.json")));
  assert.deepEqual([sbx.mcpMode, sbx.staticMcp], ["dynamic", ["hds-test-echo"]]);
  const reg = parseMcpList(fx("mcp-ls.json"));
  const m = loadedMap([{ ...sbx, state: "running" }, { name: "off", state: "stopped", mcpMode: "dynamic", staticMcp: ["hds-test-echo", "gone"] }], reg);
  assert.deepEqual(m.loadedIn.get("hds-test-echo").map(x => [x.sandbox, x.running]), [["hds-test-a", true], ["off", false]]);
  assert.deepEqual(m.dangling, [{ server: "gone", sandbox: "off", running: false, static: false }]);
  // sbx rm leaves it loaded (verified): unload from running sandboxes first, report the stopped ones.
  assert.deepEqual(removePlan("hds-test-echo", m.loadedIn), { unloadFrom: ["hds-test-a"], staysIn: ["off"] });
});

test("register: --flag=value (a leading dash stays a value), duplicates refused, URLs run in a terminal", () => {
  const c = addArgv({ name: "fs", kind: "command", command: "/usr/bin/node", args: ["server.js", "-i"], dir: "/srv/data" });
  assert.deepEqual(c.argv, ["--no-input", "mcp", "add", "fs", "--command=/usr/bin/node", "--args=server.js", "--args=-i", "--dir=/srv/data"]);
  assert.equal(c.interactive, false);
  assert.match(c.warnings.join(), /on this computer, with your permissions/);
  const u = addArgv({ name: "notion", kind: "url", url: "https://mcp.notion.com/mcp" });
  assert.deepEqual([u.argv, u.interactive], [["mcp", "add", "notion", "--url=https://mcp.notion.com/mcp"], true]);
  assert.match(addArgv({ name: "fs", kind: "url", url: "https://x.example" }, { existing: [{ name: "fs" }] }).errors.join(), /already registered/);
  assert.match(addArgv({ name: "a", kind: "url", url: "http://x.example" }).errors.join(), /https/);
  assert.match(addArgv({ name: "a", kind: "url", url: "https://x.example/mcp?token=abc" }).errors.join(), /Don't put a key/);
  assert.match(addArgv({ name: "a", kind: "command", command: "srv", args: ["a,b"] }).errors.join(), /comma/);
  assert.match(addArgv({ name: "a", kind: "command", command: "--evil" }).errors.join(), /Not a program/);
  assert.match(addArgv({ name: "a", kind: "command", command: "srv", args: ["--token=abc12345"] }).warnings.join(), /looks like a credential/);
  assert.ok(addArgv({ name: "-x", kind: "url", url: "https://x.example" }).errors.length);
  assert.ok(addArgv({ name: "a", kind: "url", url: "dhi.io/fetch-mcp:latest" }).argv);
});

test("load, unload, remove and auth argv validate names", () => {
  assert.deepEqual(loadArgv("hds-test-echo", "hds-test-a"), ["--no-input", "mcp", "load", "hds-test-echo", "--sandbox", "hds-test-a"]);
  assert.deepEqual(unloadArgv("hds-test-echo", "hds-test-a"), ["--no-input", "mcp", "unload", "hds-test-echo", "--sandbox", "hds-test-a"]);
  assert.deepEqual(removeArgv("hds-test-echo"), ["--no-input", "mcp", "rm", "--force", "hds-test-echo"]);
  assert.deepEqual(authArgv("notion"), ["mcp", "auth", "notion"]);
  assert.throws(() => loadArgv("--all", "x"));
  assert.throws(() => unloadArgv("ok", "-bad"));
});
