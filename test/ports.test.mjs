// Published ports: parsing (sbx 0.55 captured live), validation, conflicts, URLs.
import assert from "node:assert/strict";
import test from "node:test";
import { buildPublish, conflicts, describeMapping, isLoopback, localUrl, parsePorts, parsePublish, unpublishArgv } from "../mods/docker-sbx/lib/ports.js";

const LS_RUNNING = '[{"host_ip":"127.0.0.1","host_port":18080,"sandbox_port":8080,"protocol":"tcp4"},{"host_ip":"127.0.0.1","host_port":32768,"sandbox_port":3000,"protocol":"tcp4"}]';
const LS_STOPPED = '[{"host_ip":"127.0.0.1","sandbox_port":3000,"protocol":"tcp4","inactive":true},{"host_ip":"127.0.0.1","host_port":18080,"sandbox_port":8080,"protocol":"tcp4","inactive":true}]';
const PUB = '[{"action":"published","host_ip":"127.0.0.1","host_port":32768,"sandbox_port":3000,"protocol":"tcp4"}]';

test("port ls: running and stopped (inactive, automatic host port not yet bound)", () => {
  const r = parsePorts(LS_RUNNING, "sa");
  assert.deepEqual(r[0], { sandbox: "sa", hostIp: "127.0.0.1", hostPort: 18080, sandboxPort: 8080, protocol: "tcp4", inactive: false });
  const s = parsePorts(LS_STOPPED, "sa");
  assert.equal(s[0].hostPort, null);
  assert.equal(s[0].inactive, true);
  assert.match(describeMapping(s[0]), /chosen at start.*inactive/);
});

test("publish result: success, and sbx's conflict error even with exit 0", () => {
  assert.equal(parsePublish(PUB, "", "sa").ok, true);
  const e = parsePublish("", "error: request[0]: port 127.0.0.1:18080/tcp4 is already published to sandbox port 8080\n", "a");
  assert.equal(e.ok, false);
  assert.match(e.error, /already published/);
});

test("publish: loopback by default, automatic host port, exact argv", () => {
  const b = buildPublish({ sandbox: "sa", sandboxPort: "3000" });
  assert.deepEqual(b.argv, ["--no-input", "port", "publish", "sa", "3000", "--json"]);
  assert.equal(b.external, false);
  assert.deepEqual(buildPublish({ sandbox: "sa", sandboxPort: "3000", hostPort: "8080", protocol: "tcp" }).argv.at(-2), "8080:3000/tcp");
});

test("publish: external bind addresses are flagged for explicit confirmation", () => {
  const b = buildPublish({ sandbox: "sa", sandboxPort: "3000", hostPort: "8080", hostIp: "0.0.0.0" });
  assert.equal(b.external, true);
  assert.match(b.warnings[0].text, /every network interface/);
  assert.equal(b.argv.at(-2), "0.0.0.0:8080:3000");
  assert.equal(buildPublish({ sandbox: "sa", sandboxPort: "3000", hostPort: "8080", hostIp: "::1" }).external, false);
  assert.equal(buildPublish({ sandbox: "sa", sandboxPort: "3000", hostPort: "8080", hostIp: "::" }).argv.at(-2), "[::]:8080:3000");
});

test("publish: validation refuses junk and option-looking input", () => {
  for (const o of [{ sandbox: "sa", sandboxPort: "0" }, { sandbox: "sa", sandboxPort: "70000" }, { sandbox: "sa", sandboxPort: "3000", hostPort: "x" },
    { sandbox: "sa", sandboxPort: "3000", hostIp: "1.2.3.4" }, { sandbox: "sa", sandboxPort: "3000", hostPort: "80", hostIp: "--rm" }, { sandbox: "-a", sandboxPort: "1" },
    { sandbox: "sa", sandboxPort: "3000", protocol: "sctp" }]) assert.equal(buildPublish(o).argv, null, JSON.stringify(o));
});

test("conflicts: same host port and transport on overlapping addresses; two sandboxes may share an internal port", () => {
  const ex = [...parsePorts(LS_RUNNING, "sa")];
  assert.equal(conflicts(ex, 18080).length, 1);
  assert.equal(conflicts(ex, 18080, null, "udp").length, 0, "UDP doesn't clash with TCP");
  assert.match(buildPublish({ sandbox: "sb", sandboxPort: "9", hostPort: "18080" }, ex).errors[0], /already published for sa/);
  const b = buildPublish({ sandbox: "sb", sandboxPort: "8080", hostPort: "18081" }, ex);
  assert.deepEqual(b.errors, [], "b:8080 next to a:8080 on another host port");
  assert.equal(conflicts(ex, 18080, "0.0.0.0").length, 1, "all interfaces overlaps loopback");
});

test("unpublish removes exactly one mapping; automatic ones by sandbox port", () => {
  const [m, auto] = [parsePorts(LS_RUNNING, "sa")[0], parsePorts(LS_STOPPED, "sa")[0]];
  assert.deepEqual(unpublishArgv(m), ["--no-input", "port", "unpublish", "sa", "18080:8080/tcp4"]);
  assert.deepEqual(unpublishArgv(auto), ["--no-input", "port", "unpublish", "sa", "3000/tcp4"]);
  assert.deepEqual(unpublishArgv({ ...m, hostIp: "0.0.0.0" }).at(-1), "0.0.0.0:18080:8080/tcp4");
});

test("local URLs: TCP only, loopback for all-interfaces, IPv6 bracketed", () => {
  const m = parsePorts(LS_RUNNING, "sa")[0];
  assert.equal(localUrl(m), "http://127.0.0.1:18080/");
  assert.equal(localUrl(m, "https"), "https://127.0.0.1:18080/");
  assert.equal(localUrl({ ...m, hostIp: "0.0.0.0" }), "http://127.0.0.1:18080/");
  assert.equal(localUrl({ ...m, hostIp: "::1" }), "http://[::1]:18080/");
  assert.equal(localUrl({ ...m, protocol: "udp4" }), null);
  assert.equal(localUrl({ ...m, hostPort: null }), null);
  assert.equal(localUrl(m, "javascript"), null);
  assert.ok(isLoopback("127.0.0.2") && !isLoopback("192.168.1.2"));
});

test("URLs only from real IP addresses and ports (they reach the system browser)", () => {
  assert.equal(localUrl({ hostIp: "evil.example/#", hostPort: 80, protocol: "tcp4" }), null);
  assert.equal(localUrl({ hostIp: "127.0.0.1", hostPort: 70000, protocol: "tcp4" }), null);
  assert.equal(localUrl({ hostIp: "::1", hostPort: 8080, protocol: "tcp6" }), "http://[::1]:8080/");
  assert.equal(localUrl({ hostIp: "127.0.0.1", hostPort: 53, protocol: "udp4" }), null);
});
