// Secrets (0.3.0, phase 3): shapes captured live with sbx 0.55 and dummy values only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cleanSecretOutput, customSecretArgv, describeSecret, parseSecrets, propagation, removeSecretArgv, serviceSecretArgv, servicesFromHelp } from "../mods/docker-sbx/lib/secrets.js";

const fx = n => readFileSync(new URL(`./fixtures/sbx-0.55-json/${n}`, import.meta.url), "utf8");

test("custom secrets (captured live): scope, placeholder, and no value field at all", () => {
  const { secrets } = parseSecrets(fx("secret-ls-custom-live.json"));
  assert.deepEqual(secrets.map(s => [s.kind, s.scope, s.sandbox, s.env, s.hosts[0], s.placeholder]), [
    ["custom", "global", null, "HDS_DUMMY_GLOBAL", "api.hds-dummy2.invalid", "sbx-cs-P0GoC4fOq3jL1G7V"],
    ["custom", "sandbox", "hds-test-a", "HDS_DUMMY_KEY", "api.hds-dummy.invalid", "sbx-cs-PrUS537v5ACjpTDE"],
  ]);
  for (const s of secrets) assert.ok(!("secret" in s) && !("value" in s), "the masked value is dropped");
  assert.doesNotMatch(JSON.stringify(secrets), /redacted|\*{3}/);
});

test("set-custom argv carries no value (sbx prompts, masked); removal is scoped by placeholder", () => {
  const { errors, argv } = customSecretArgv({ scope: "sandbox", sandbox: "hds-test-a", hosts: ["api.hds-dummy.invalid"], env: "HDS_DUMMY_KEY", source: "prompt" });
  assert.deepEqual(errors, []);
  assert.deepEqual(argv, ["secret", "set-custom", "--sandbox", "hds-test-a", "--host", "api.hds-dummy.invalid", "--env", "HDS_DUMMY_KEY"]);
  const [g, s] = parseSecrets(fx("secret-ls-custom-live.json")).secrets;
  assert.deepEqual(removeSecretArgv(g), ["--no-input", "secret", "rm", "--placeholder", "sbx-cs-P0GoC4fOq3jL1G7V", "-f"]);
  assert.deepEqual(removeSecretArgv(s), ["--no-input", "secret", "rm", "--placeholder", "sbx-cs-PrUS537v5ACjpTDE", "--sandbox", "hds-test-a", "-f"]);
});

test("sbx secret rm prints a partly masked value; the panel never shows that line", () => {
  const out = cleanSecretOutput(fx("secret-rm-output-live.txt"));
  assert.doesNotMatch(out, /hds-du|\*\*\*|-123/);
  assert.match(out, /Removed 1 custom secret for placeholder sbx-cs-PrUS537v5ACjpTDE/);
});

test("custom secret propagation note matches what was observed (restart doesn't add the variable)", () => {
  assert.match(propagation("custom"), /only in sandboxes created afterwards/);
  assert.match(propagation("custom"), /restarting doesn't add it/);
});

test("service secrets: services from this sbx's help (local list), OAuth only for openai globally", () => {
  const services = servicesFromHelp(readFileSync(new URL("./fixtures/sbx-0.55-help/secret_set.txt", import.meta.url), "utf8"));
  assert.ok(services.includes("copilot") && services.includes("openrouter") && !services.includes("aws"), "the first (local) list, not the cloud one");
  assert.deepEqual(serviceSecretArgv({ service: "openai", scope: "global", mode: "oauth" }, { services }).argv, ["secret", "set", "openai", "--oauth"]);
  assert.match(serviceSecretArgv({ service: "anthropic", scope: "global", mode: "oauth" }, { services }).errors.join(), /only for openai/);
  assert.match(serviceSecretArgv({ service: "openai", scope: "sandbox", sandbox: "hds-test-a", mode: "oauth" }, { services, validSandbox: () => true }).errors.join(), /only for openai/);
  assert.deepEqual(serviceSecretArgv({ service: "github", scope: "sandbox", sandbox: "hds-test-a" }, { services, validSandbox: () => true }).argv, ["secret", "set", "github", "--sandbox", "hds-test-a"]);
  assert.ok(serviceSecretArgv({ service: "nope", scope: "global" }, { services }).errors.length);
});

test("descriptions name hosts, variable, scope and source, never a value", () => {
  const [g, s] = parseSecrets(fx("secret-ls-custom-live.json")).secrets;
  assert.equal(describeSecret(g), "Sent to api.hds-dummy2.invalid · HDS_DUMMY_GLOBAL holds the placeholder · every sandbox · stored value");
  assert.equal(describeSecret(s), "Sent to api.hds-dummy.invalid · HDS_DUMMY_KEY holds the placeholder · only hds-test-a · stored value");
});
