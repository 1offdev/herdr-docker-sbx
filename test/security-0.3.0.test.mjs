// Security regressions for the 0.3.0 management features (network, secrets, MCP, skills, button).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import * as P from "../mods/docker-sbx/lib/policy.js";
import * as S from "../mods/docker-sbx/lib/secrets.js";
import * as M from "../mods/docker-sbx/lib/mcp.js";
import * as K from "../mods/docker-sbx/lib/skills.js";
import * as T from "../mods/docker-sbx/lib/toolbar.js";

const ok = () => true;

test("network: no wildcard is ever added for you, broad allows need confirmation, dash-leading input is refused", () => {
  const b = P.buildRule({ decision: "allow", resources: "api.example.com", sandbox: "hds-test-a" }, { validSandbox: ok });
  assert.deepEqual(b.resources, ["api.example.com"]);
  assert.ok(!b.argv.some(a => a.includes("*")), "no wildcard added");
  const g = P.buildRule({ decision: "allow", resources: "api.example.com" }, { validSandbox: ok });
  assert.ok(g.warnings.some(w => w.confirm), "a global allow asks first");
  // A wildcard the person typed is theirs; broad ones are refused or need a confirmation.
  for (const broad of ["*", "**", "*.com", "0.0.0.0/0"]) {
    const w = P.buildRule({ decision: "allow", resources: broad, sandbox: "s" }, { validSandbox: ok });
    assert.ok(w.errors.length || w.warnings.some(x => x.confirm), broad);
  }
  assert.ok(P.buildRule({ decision: "allow", resources: "--force", sandbox: "s" }, { validSandbox: ok }).errors.length, "flag-shaped input refused");
  assert.throws(() => P.respondArgv({ id: "network:x", options: [{ id: "dismiss" }] }, "allow"), /not an option/);
});

test("secrets: a value never appears in argv; sbx prompts for it", () => {
  const c = S.customSecretArgv({ hosts: ["api.example.com"], env: "EXAMPLE_API_KEY", scope: "global", source: "prompt", value: "sk-SHOULD-NOT-APPEAR" });
  assert.ok(c.argv);
  assert.ok(!c.argv.join(" ").includes("SHOULD-NOT-APPEAR"));
  assert.ok(!c.argv.includes("--no-input"), "interactive: sbx asks for the value without echo");
  const s = S.serviceSecretArgv({ service: "anthropic", scope: "global", value: "sk-SHOULD-NOT-APPEAR" }, { services: ["anthropic"] });
  assert.ok(!s.argv.join(" ").includes("SHOULD-NOT-APPEAR"));
  assert.ok(S.customSecretArgv({ hosts: ["**"], env: "X", source: "prompt" }).errors.length, "no all-sites wildcard");
  assert.ok(S.customSecretArgv({ hosts: ["a.example.com"], env: "HTTPS_PROXY", source: "prompt" }).errors.length, "can't shadow the sandbox's proxy");
});

test("MCP: no keys in addresses, values can't become flags, Docker account not kept, header values dropped", () => {
  assert.ok(M.addArgv({ name: "x", kind: "url", url: "https://mcp.example.com/?api_key=abc" }).errors.length);
  assert.ok(M.addArgv({ name: "x", kind: "url", url: "http://mcp.example.com/" }).errors.length);
  assert.ok(M.addArgv({ name: "x", kind: "command", command: "--evil" }).errors.length);
  const a = M.addArgv({ name: "x", kind: "command", command: "/usr/bin/srv", args: ["-v"] });
  assert.ok(a.argv.includes("--args=-v"), "--flag=value form");
  const l = M.parseMcpList(JSON.stringify([{ name: "x", gateway: { name: "g", signed_in_as: "person@example.com" } }]));
  assert.ok(!JSON.stringify(l).includes("person@example.com"));
  const i = M.parseMcpInspect(JSON.stringify({ name: "x", url: "https://h/p?token=abc", headers: { Authorization: "Bearer abc" } }));
  assert.ok(!JSON.stringify(i).includes("abc"));
});

test("skills: only remote repositories, no credentials in addresses, git hardened and fetch-only", () => {
  for (const bad of ["file:///etc", "ext::sh -c id", "/tmp/repo", "-uhack", "https://user:tok@github.com/o/r", "https://tok@github.com/o/r", "a b"])
    assert.ok(K.checkRepo(bad).errors.length, bad);
  const p = K.previewArgv("https://github.com/o/r", "/cache/skill-preview.git");
  for (const step of [p.init, p.fetch, p.list, p.show("x/SKILL.md")]) {
    assert.ok(step.includes("protocol.ext.allow=never") && step.includes("protocol.file.allow=never"));
    assert.ok(!step.includes("checkout") && !step.includes("clone"), "never checks out");
  }
  assert.equal(p.fetch[p.fetch.indexOf("--") + 1], "https://github.com/o/r", "URL after --");
  assert.equal(K.parseSources(JSON.stringify({ skills: { s: { repository: "https://u:p@h/o/r", commit: "abcdef1" } } })).get("s").checkable, false);
  assert.ok(!JSON.stringify([...K.parseSources(JSON.stringify({ skills: { s: { repository: "https://u:p@h/o/r" } } }))]).includes("u:p"));
  assert.throws(() => K.removeArgv(["--all"]));
  assert.throws(() => K.addArgv("o/r", ["../x"]));
  assert.equal(K.parseSkillMd(`---\nname: x\ndescription: ${"a".repeat(5000)}\n---`).description.length, 300, "untrusted text capped");
});

test("button: Herdr's own layouts are never edited; only the mod's block is ever removed", () => {
  for (const n of T.SHIPPED_LAYOUTS) assert.ok(T.addButton(n, { id: "root" }).refused);
  assert.equal(T.removeButton({ floating: [{ id: T.BUTTON_ID, content: { mod: "someone-else" } }] }).removed, false);
});

test("new views run commands only as argv arrays (no shell strings)", () => {
  const dir = new URL("../mods/docker-sbx/views/", import.meta.url);
  for (const f of readdirSync(dir)) {
    const src = readFileSync(new URL(f, dir), "utf8");
    assert.ok(!/exec\([^)]*["'](?:sh|bash|cmd|powershell)(?:\.exe)?["']/.test(src), `${f}: no shell as the program`);
    assert.ok(!/["']-c["']\s*,\s*`/.test(src), `${f}: no -c with an interpolated string`);
  }
});
