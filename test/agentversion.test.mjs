// Agent versions: kit digest ↔ Docker Hub tag, installed version, supported updaters only.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { binaryFromKit, compareVersions, curlArgv, hubTagsUrl, kitOf, parseHubTags, parseVersion, updateAdvice, updateArgv, versionArgv } from "../mods/docker-sbx/lib/agentversion.js";

const HUB = readFileSync(new URL("./fixtures/hub_sbx_codex_tags.json", import.meta.url), "utf8");
const D = "sha256:1021dd3b72b2cb7546ccf7e2cd205c875fe29b4f15ae819fdb46febcd64427ea"; // hds-test-v4's kit (sbx inspect, live)

test("kit from sbx inspect (live shape) and the binary from sbx kit inspect", () => {
  assert.deepEqual(kitOf({ kits: [`docker.io/sbx/codex@${D}`] }), { repo: "docker.io/sbx/codex", digest: D, ref: `docker.io/sbx/codex@${D}` });
  assert.equal(kitOf({ kits: [] }), null);
  assert.equal(binaryFromKit("  Name:  codex\n  Binary:             codex\n"), "codex");
  assert.equal(binaryFromKit("  Binary: rm -rf /\n"), null);
});

test("Docker Hub tags (captured): the sandbox's digest names its kit version; latest names the newest", () => {
  const r = parseHubTags(HUB, D);
  assert.match(r.kit ?? "", /^\d+\.\d+\.\d+$/);
  assert.match(r.latest ?? "", /^\d+\.\d+\.\d+$/);
  assert.equal(typeof r.newer, "boolean");
  const old = JSON.parse(HUB).results.find(t => t.name !== "latest" && t.digest !== JSON.parse(HUB).results.find(x => x.name === "latest").digest);
  if (old) assert.equal(parseHubTags(HUB, old.digest).newer, true);
  assert.deepEqual(parseHubTags("not json", D), { kit: null, latest: null, newer: null });
});

test("installed version parsing", () => {
  assert.equal(parseVersion("codex-cli 0.174.0\n"), "0.174.0");
  assert.equal(parseVersion("2.1.337 (Claude Code)"), "2.1.337");
  assert.equal(parseVersion("nope"), null);
  assert.ok(compareVersions("0.174.0", "0.173.9") > 0 && compareVersions("2.1.10", "2.1.9") > 0 && compareVersions("1.0.0", "1.0.0") === 0);
});

test("argv: fixed commands, validated names; only Hub URLs for docker.io kits", () => {
  assert.deepEqual(versionArgv("hds-test-v4", "codex"), ["--no-input", "exec", "hds-test-v4", "codex", "--version"]);
  assert.throws(() => versionArgv("hds-test-v4", "codex; rm"));
  assert.deepEqual(updateArgv("hds-test-v4", "codex"), ["--no-input", "exec", "hds-test-v4", "codex", "update"]);
  assert.deepEqual(updateArgv("s1", "claude"), ["--no-input", "exec", "s1", "claude", "update"]);
  assert.equal(updateArgv("s1", "gemini"), null, "no invented universal updater");
  assert.equal(updateArgv("-x", "codex"), null);
  assert.equal(hubTagsUrl("docker.io/sbx/codex"), "https://hub.docker.com/v2/repositories/sbx/codex/tags?page_size=50&ordering=last_updated");
  assert.equal(hubTagsUrl("ghcr.io/x/y"), null);
  assert.equal(hubTagsUrl("docker.io/sbx/../x"), null);
  assert.deepEqual(curlArgv("https://x/"), ["-fsSL", "--proto", "=https", "--max-time", "20", "--", "https://x/"]);
});

test("advice never suggests removing a sandbox and explains the kit", () => {
  const t = updateAdvice({ agent: "gemini", sandbox: "s", kit: "1.0.0", latest: "1.1.0", repo: "docker.io/sbx/gemini" }).join(" ");
  assert.match(t, /no updater the panel can run/);
  assert.match(t, /sbx create --pull always gemini/);
  assert.match(t, /never removes a sandbox/);
  assert.match(updateAdvice({ agent: "codex", sandbox: "s", installed: "0.175.0", kit: "0.174.0" }).join(" "), /updated inside this sandbox/);
});
