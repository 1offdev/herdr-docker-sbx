import assert from "node:assert/strict";
import test from "node:test";
import { buildReport, classifyMachineAddError, classifySpawnError, diagnostic } from "../mods/docker-sbx/lib/diagnose.js";
import { cleanForDisplay, envNames, MASK, redactText, safeText, shortenHome } from "../mods/docker-sbx/lib/redact.js";

// Fake, token-shaped strings built at runtime (never real credentials).
const fake = (prefix, n) => prefix + "Ab9".repeat(Math.ceil(n / 3)).slice(0, n);

test("token shapes, secret-named values, headers and URL passwords are masked", () => {
  const secrets = [fake("sk-ant-", 30), fake("sk-proj-", 24), fake("ghp_", 30), fake("github_pat_", 30), fake("xoxb-", 20), "AKIA" + "ABCDEFGHIJKLMNOP",
    fake("dckr_pat_", 20), "eyJ" + "a".repeat(12) + "." + "b".repeat(12) + "." + "c".repeat(8)];
  const text = secrets.join(" and ");
  const out = redactText(text);
  for (const s of secrets) assert.ok(!out.includes(s.slice(-10)), s.slice(0, 8));
  for (const [input, leak] of [
    ["Authorization: Bearer abcdef0123456789xyz", "abcdef0123456789xyz"],
    ['{"api_key": "supersecretvalue", "name": "ok"}', "supersecretvalue"],
    ["OPENAI_API_KEY=hunter2hunter2", "hunter2hunter2"],
    ["client_secret: s3cr3tvalue", "s3cr3tvalue"],
    ["https://user:pa55word@example.com/x", "pa55word"],
    ["-----BEGIN OPENSSH PRIVATE KEY-----\nAAAAB3Nza\n-----END OPENSSH PRIVATE KEY-----", "AAAAB3Nza"],
  ]) {
    const r = redactText(input);
    assert.ok(!r.includes(leak), input);
    assert.ok(r.includes(MASK) || r.includes("private key"), input);
  }
  assert.equal(redactText("sbx stop demo1: sandbox stopped"), "sbx stop demo1: sandbox stopped");
  assert.match(redactText('{"name":"ok"}'), /"name":"ok"/);
});

test("home folders are shortened on every OS; control characters stripped", () => {
  assert.equal(shortenHome("/home/me/proj and /home/me", "/home/me"), "~/proj and ~");
  assert.equal(shortenHome("/home/meadow/x", "/home/me"), "/home/meadow/x");
  assert.equal(shortenHome("C:\\Users\\Me Ü\\p and c:/users/me ü/q", "C:\\Users\\Me Ü"), "~\\p and ~/q");
  assert.equal(shortenHome("/Users/me/p", "/Users/me"), "~/p");
  assert.equal(cleanForDisplay("\x1b[31mred\x1b[0m\x07 ok\x00"), "red ok");
  assert.equal(cleanForDisplay("x".repeat(10), 5), "xxxx…");
  assert.equal(safeText(`token=abcd1234 at /home/me/x`, { home: "/home/me" }), `token=${MASK} at ~/x`);
  assert.deepEqual(envNames({ B: "secret-value", A: "x" }), ["A", "B"]);
});

test("diagnostics cover every brief case with a fix or a command", () => {
  for (const code of ["sbx-not-found", "hc-not-found", "sbx-daemon-down", "sbx-unsupported", "ssh-not-configured", "ssh-timeout", "remote-install-failed",
    "remote-core-incompatible", "name-conflict", "stale-registration", "auth-failed", "sbx-policy", "machine-unreachable", "machine-needs-login"]) {
    const d = diagnostic(code);
    assert.ok(d.title && d.detail, code);
    assert.ok(d.fix || d.command || code === "name-conflict" || code === "sbx-unsupported", `${code} has no next step`);
  }
  assert.match(diagnostic("sbx-failed", { detail: "boom" }).detail, /boom/);
  assert.equal(diagnostic("no-such-code").code, "no-such-code");
  const add = (kind, message = "") => classifyMachineAddError({ kind, message });
  assert.equal(add("hc_missing"), "remote-core-missing");
  assert.equal(add("install_failed"), "remote-install-failed");
  assert.equal(add("incompatible"), "remote-core-incompatible");
  assert.equal(add("name_taken"), "name-conflict");
  assert.equal(add("already_added"), "already-added");
  assert.equal(add("unreachable", "ssh: Permission denied (publickey)"), "auth-failed");
  assert.equal(add("unreachable", "ssh: connect to host x: Connection timed out"), "ssh-timeout");
  assert.equal(add("unreachable", "ssh: Could not resolve hostname a.sbx"), "ssh-not-configured");
  assert.equal(add("unreachable", "refused"), "machine-unreachable");
  assert.equal(classifyMachineAddError(null, { timedOut: true }), "ssh-timeout");
  assert.equal(classifySpawnError("sbx", new Error("No such file or directory (os error 2)")), "sbx-not-found");
  assert.equal(classifySpawnError("hc", new Error("timed out after 150000 ms")), "ssh-timeout");
  assert.equal(classifySpawnError("ssh", new Error("not found")), "ssh-missing");
});

test("the copyable report is complete and redacted", () => {
  const report = buildReport({
    mod: { version: "0.2.0", build: "abc123def456", commit: "0123abc" },
    host: { platform: "linux", arch: "aarch64" },
    versions: { desktop: "0.1.20", hc: "0.1.23", sbxClient: "0.55.0", sbxServer: "0.55.0", sbxApi: "0.53.0" },
    daemon: "running",
    caps: { start: { available: true }, machineDisable: { available: false, reason: "Herdr Core has no machine disable" } },
    warnings: [{ code: "hc-untested", text: "x" }],
    ssh: { configured: true, warnings: [{ code: "ssh-forward-agent", text: "on" }] },
    checks: [{ name: "Virtualization", status: "fail", message: "no hypervisor present" }],
    rows: [{ name: "alpha", lifecycle: "running", registration: { kind: "ssh", machine: "alpha" }, connection: "connected", machine: { version: "0.1.23" },
      agent: "codex", sessions: { spaces: 1, terminals: 2, agents: 1 }, warnings: [{ code: "remote-core-old" }] }],
    stale: [{ machine: "gone", target: "gone.sbx", state: "unreachable" }],
    errors: [{ at: 0, text: "hc failed: token=abcdefgh1234 at /home/me/.config/x" }],
  }, "/home/me");
  for (const s of ["0.2.0", "abc123def456", "linux aarch64", "Herdr Desktop: 0.1.20", "client 0.55.0", "machineDisable: no", "ssh-forward-agent",
    "fail: Virtualization", "alpha: docker running; herdr ssh \"alpha\", connected, remote core 0.1.23", "remote-core-old", "gone → gone.sbx"]) {
    assert.ok(report.includes(s), s);
  }
  assert.ok(!report.includes("abcdefgh1234") && !report.includes("/home/me"));
  assert.match(report, /~\/\.config\/x/);
});

test("0.2.2: the report lists environment checks by name and outcome only", () => {
  const report = buildReport({
    mod: { version: "0.2.2" }, host: {}, versions: {}, caps: {}, rows: [],
    envChecks: { "sbx-test": { at: Date.UTC(2026, 11, 5), ok: true, changed: true, detail: "core 1700 → 1812", text: "Herdr in sbx-test now uses Docker's environment for new terminals (it was missing HTTPS_PROXY, SSL_CERT_FILE)." } },
  }, "/home/me");
  assert.match(report, /## Herdr environment in sandboxes \(names only\)/);
  assert.match(report, /- sbx-test at 2026-12-05T00:00:00.000Z: refreshed; core 1700 → 1812; Herdr in sbx-test now uses Docker's environment/);
});
