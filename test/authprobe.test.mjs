// Sign-in probe: runs the real script under bash against a fake home and fake processes,
// and checks that no credential or environment value can appear in its output.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROBE_SCRIPT, probeArgv, parseProbe, assessProbe, standaloneProbe, compactProbe } from "../mods/docker-sbx/lib/authprobe.js";

const b64 = o => Buffer.from(JSON.stringify(o)).toString("base64url");
const SECRET_ACCESS = `${b64({ alg: "none" })}.${b64({ iss: "https://auth.openai.com", exp: 2000000000, iat: 1900000000, email: "someone@example.invalid" })}.SIGNATURE-SECRET-ACCESS-0123456789`;
const SECRET_REFRESH = "rt_SECRET-REFRESH-TOKEN-abcdefghijklmnopqrstuvwxyz";
const SENTINEL_REFRESH = "oai-ort01-proxy-managed";
const PROXY_VALUE = "http://user:SECRET-PROXY-PASSWORD@gateway.invalid:3128";
const linux = process.platform === "linux" && spawnSync("bash", ["-c", "true"]).status === 0;

function fakeHome({ refresh = SENTINEL_REFRESH, apiKey } = {}) {
  const h = mkdtempSync(join(tmpdir(), "hds-probe-"));
  mkdirSync(join(h, ".codex/log"), { recursive: true });
  writeFileSync(join(h, ".codex/auth.json"), JSON.stringify({ auth_mode: "chatgpt", OPENAI_API_KEY: apiKey ?? null, last_refresh: "2026-12-05T10:00:00Z",
    tokens: { id_token: SECRET_ACCESS, access_token: SECRET_ACCESS, refresh_token: refresh, account_id: "acct-SECRET-ID" } }));
  writeFileSync(join(h, ".codex/config.toml"), [
    'model = "gpt-6"', 'model_provider = "openai"', 'chatgpt_base_url = "https://user:hunter2pw@chatgpt.invalid/backend-api/"',
    'experimental_bearer_token = "SECRET-BEARER"', '[model_providers.custom]', 'base_url = "https://example.invalid/v1"', 'env_key = "SECRET_ENV_NAME_VALUE"',
    '[projects."/home/agent/private-project"]', 'trust_level = "trusted"'].join("\n"));
  writeFileSync(join(h, ".codex/log/codex-tui.log"), [
    "2026-12-05T10:01:00Z ERROR unexpected status 401 Unauthorized: Bearer SECRET-IN-LOG",
    "2026-12-05T10:01:01Z ERROR Failed to refresh token: 401",
    "2026-12-05T10:01:02Z INFO ok"].join("\n"));
  return h;
}

function runProbe(home, env = {}) {
  const r = spawnSync("bash", ["-c", PROBE_SCRIPT], {
    env: { PATH: process.env.PATH, HOME: home, HDS_NODE_AUTH: probeArgv("x")[2].slice("HDS_NODE_AUTH=".length), HTTPS_PROXY: PROXY_VALUE, SBX_CRED_OPENAI_MODE: "oauth", ...env },
    encoding: "utf8", timeout: 30000 });
  return r.stdout + r.stderr;
}

const SECRETS = [SECRET_ACCESS, "SIGNATURE-SECRET-ACCESS", "SECRET-REFRESH-TOKEN", "SECRET-PROXY-PASSWORD", "hunter2pw", "SECRET-BEARER", "SECRET-IN-LOG", "acct-SECRET-ID", "someone@example.invalid", "SECRET_ENV_NAME_VALUE", "private-project", "oauth"];

test("probe argv: fixed script, validated name is the only variable part", () => {
  const a = probeArgv("hds-test-a");
  assert.deepEqual([a[0], a[1], a[3], a[4], a[5]], ["exec", "-e", "hds-test-a", "bash", "-c"]);
  assert.equal(a[6], PROBE_SCRIPT);
  assert.ok(!PROBE_SCRIPT.includes("§"));
  assert.ok(!/\bcat\b[^\n]*auth\.json/.test(PROBE_SCRIPT), "never cats the credential file");
  assert.ok(!/(^|\s)(rm|mv|cp|tee|sed -i|chmod|chown|kill|pkill)\s[^\n]*\.codex/.test(PROBE_SCRIPT), "read-only towards ~/.codex");
});

test("probe output never contains a credential, env value or private path", { skip: !linux }, () => {
  const h = fakeHome();
  try {
    const out = runProbe(h);
    for (const s of SECRETS) assert.ok(!out.includes(s), `leaked ${s}`);
    const p = parseProbe(out);
    assert.equal(p.complete, true, out);
    assert.equal(p["auth.present"], "yes");
    assert.match(p["auth.access_token"], /^jwt len=\d+ fp=[0-9a-f]{12} iss=https:\/\/auth\.openai\.com exp=2033-05-18T03:33:20\.000Z iat=/);
    assert.match(p["auth.refresh_token"], /^sentinel len=\d+ fp=[0-9a-f]{12}$/);
    assert.equal(p["auth.api_key"], "unset");
    assert.equal(p["auth.last_refresh"], "2026-12-05T10:00:00Z");
    assert.ok(p.config.includes('model_provider = "openai"'));
    assert.ok(p.config.some(l => l.includes("//<userinfo>@chatgpt.invalid")));
    assert.ok(p.config.includes("[projects.<path>]"));
    assert.ok(!p.config.some(l => /bearer|env_key/i.test(l)));
    assert.match(p.reference.HTTPS_PROXY, /^[0-9a-f]{12}$/);
    assert.equal(p.reference.SBX_CRED_OPENAI_MODE?.length, 12);
    assert.deepEqual(p.logs["codex-tui.log"].http401, "2");
    assert.deepEqual(p.logs["codex-tui.log"].refresh_failed, "1");
  } finally { rmSync(h, { recursive: true, force: true }); }
});

test("probe sees a codex process started with a different proxy environment", { skip: !linux }, async () => {
  const h = fakeHome();
  const bin = join(h, "bin"); mkdirSync(bin);
  copyFileSync("/bin/sleep", join(bin, "codex"));
  const child = spawn(join(bin, "codex"), ["30"], { env: { PATH: process.env.PATH, HOME: h, HTTPS_PROXY: "http://other.invalid:1" }, stdio: "ignore" });
  try {
    await new Promise(r => setTimeout(r, 300));
    const out = runProbe(h);
    assert.ok(!out.includes("other.invalid"));
    const p = parseProbe(out);
    const mine = p.procs[String(child.pid)];
    assert.ok(mine, out);
    assert.equal(mine.info.comm, "codex");
    const f = assessProbe(p);
    assert.ok(f.some(x => x.key === `env-${child.pid}` && /HTTPS_PROXY/.test(x.text) && /started by (Docker|Herdr Core)/.test(x.text)), JSON.stringify(f));
  } finally { child.kill(); rmSync(h, { recursive: true, force: true }); }
});

test("comparison: token shape and file changes, new 401s, restarts", () => {
  const base = { complete: true, time: "T1", uptime_s: "500", "auth.fp": "aaa", "config.fp": "c1", "persistent.fp": "p1",
    "auth.access_token": "sentinel len=40 fp=111111111111", "auth.refresh_token": "sentinel len=40 fp=222222222222", logs: { "codex-tui.log": { http401: "0" } }, procs: {} };
  const after = { ...base, time: "T2", uptime_s: "900", "auth.fp": "bbb", "auth.access_token": "jwt len=900 fp=333333333333", "auth.last_refresh": "2026-12-05T11:00:00Z",
    logs: { "codex-tui.log": { http401: "3", refresh_failed: "1" } } };
  const keys = assessProbe(after, base).map(x => x.key);
  for (const k of ["token-shape-access_token", "auth-changed", "new-401", "refresh-failed"]) assert.ok(keys.includes(k), k);
  assert.ok(!keys.includes("restarted"));
  assert.ok(assessProbe({ ...base, uptime_s: "10", time: "T3" }, base).some(x => x.key === "restarted"));
  assert.deepEqual(assessProbe(base, base).filter(x => x.level === "warn"), []);
  assert.ok(assessProbe({ complete: false }).some(x => x.key === "incomplete"));
});

test("herdr vs docker launch is read from the parent chain", () => {
  const p = parseProbe("proc.42=comm=codex age_s=12 chain=codex<sh<hc<hc args=codex --no-daemon \nproc.42.env=HTTPS_PROXY:unset HOME:abcabcabcabc\nprobe.end=ok\nenv.reference=HTTPS_PROXY:0123456789ab HOME:abcabcabcabc");
  const f = assessProbe(p);
  assert.ok(f.some(x => x.key === "env-42" && /Herdr Core/.test(x.text)));
  assert.ok(f.some(x => x.key === "codex-procs" && /42 \(herdr, 12 s\)/.test(x.text)));
  const c = compactProbe(p);
  assert.equal(c.procs["42"].info.args, undefined);
});

test("scripts/sbx-auth-probe.sh is generated from the module", () => {
  const file = readFileSync(new URL("../scripts/sbx-auth-probe.sh", import.meta.url), "utf8");
  assert.equal(file, standaloneProbe());
});

test("standalone probe runs from stdin like `sbx exec -i <name> bash -s`", { skip: !linux }, () => {
  const h = fakeHome();
  try {
    const r = spawnSync("bash", ["-s"], { input: standaloneProbe(), env: { PATH: process.env.PATH, HOME: h }, encoding: "utf8", timeout: 30000 });
    const p = parseProbe(r.stdout);
    assert.equal(p.complete, true, r.stdout + r.stderr);
    assert.match(p["auth.refresh_token"], /^sentinel/);
    for (const s of SECRETS) assert.ok(!(r.stdout + r.stderr).includes(s), `leaked ${s}`);
  } finally { rmSync(h, { recursive: true, force: true }); }
});
