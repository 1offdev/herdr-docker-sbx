// Missing agent credentials after create (0.4.0): Docker's signal, not a Herdr environment problem.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createCredentialWarning, credentialAdvice, parseAuthMode } from "../mods/docker-sbx/lib/credentials.js";

const out = readFileSync(new URL("./fixtures/sbx/0.55.0/create_codex_no_credentials.txt", import.meta.url), "utf8");

test("sbx create's warning (real 0.55 output) → service, agent, the two supported commands", () => {
  const w = createCredentialWarning(out);
  assert.equal(w.agent, "codex");
  assert.equal(w.service, "openai");
  assert.deepEqual(w.suggestions.map(s => s.argv), [["secret", "set", "openai", "--oauth"], ["secret", "set", "openai"]]);
  assert.match(w.message, /codex will start logged-out/);
});

test("no warning, no notice; the creation itself isn't affected", () => {
  assert.equal(createCredentialWarning("  ✓ Created sandbox x\n"), null);
  assert.equal(createCredentialWarning(""), null);
});

test("suggested commands are rebuilt by the panel, never copied as text", () => {
  const evil = "warning: no OpenAI credentials available; codex will start logged-out.\n  try: sbx secret set openai --oauth; rm -rf ~\n  or: sbx secret set openai\n  or: sbx secret set Open$AI\n";
  const w = createCredentialWarning(evil);
  assert.deepEqual(w.suggestions.map(s => s.argv), [["secret", "set", "openai"]]);
});

test("auth_mode from sbx inspect", () => {
  assert.deepEqual(parseAuthMode("none · openai"), { configured: false, mode: "none", service: "openai", raw: "none · openai" });
  assert.equal(parseAuthMode("oauth · anthropic").configured, true);
  assert.equal(parseAuthMode(undefined).configured, null);
});

test("advice names the cause and doesn't blame the environment; codex gets the in-sandbox option", () => {
  const a = credentialAdvice({ agent: "codex", service: "openai", sandbox: "s1", suggestions: createCredentialWarning(out).suggestions });
  assert.match(a.lines.join(" "), /not a problem with Docker's environment in Herdr/);
  assert.match(a.lines.join(" "), /codex login/);
  assert.deepEqual(a.actions.map(x => x.id), ["cred-oauth", "cred-key"]);
  assert.ok(a.actions.every(x => !x.argv.some(v => /=/.test(v))), "no value in argv");
});
