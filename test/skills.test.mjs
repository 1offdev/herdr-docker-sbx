// Skills (0.3.0, phase 5): shapes captured live with sbx 0.55 (live-skills-log.txt).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as K from "../mods/docker-sbx/lib/skills.js";

const fx = n => readFileSync(new URL(`./fixtures/sbx-0.55-json/${n}`, import.meta.url), "utf8");

test("skills ls (live): names and the store; sources sit next to the store", () => {
  const l = K.parseSkillsList(fx("skills-ls-live.json"));
  assert.deepEqual(l.skills, ["hds-test-other"]);
  assert.equal(K.sourcesPath(l.store), "/home/user/.local/state/sandboxes/sandboxes/agent-skills-metadata/sources.json");
  assert.equal(K.sourcesPath("C:\\Users\\a\\AppData\\sandboxes\\agent-skills\\"), "C:\\Users\\a\\AppData\\sandboxes\\agent-skills-metadata\\sources.json");
  const src = K.parseSources(fx("skills-sources-live.json")).get("hds-test-other");
  assert.deepEqual([src.repository, src.commit.length, src.checkable], ["git://127.0.0.1/skills-repo", 40, true]);
});

test("addresses with credentials are refused, never shown, never checked with git", () => {
  assert.match(K.checkRepo("https://user:tok123@github.com/a/b").errors.join(), /Don't put a token/);
  assert.match(K.checkRepo("https://ghp_abc@github.com/a/b").errors.join(), /Don't put a token/);
  const s = K.parseSources({ version: 1, skills: { x: { repository: "https://user:tok123@git.example.com/a/b", commit: "a".repeat(40) } } }).get("x");
  assert.deepEqual([s.repository, s.checkable, s.gitUrl], ["https://•••@git.example.com/a/b", false, null]);
});

test("repository forms sbx accepts; local paths and git's special transports refused", () => {
  assert.equal(K.checkRepo("anthropics/skills").gitUrl, "https://github.com/anthropics/skills");
  for (const ok of ["https://github.com/anthropics/skills", "git@github.com:a/b.git", "ssh://git@host/a/b", "git://127.0.0.1/skills-repo"]) assert.deepEqual(K.checkRepo(ok).errors, [], ok);
  for (const bad of ["file:///tmp/x", "ext::sh -c touch% /tmp/pwned", "-uhack", "/tmp/repo", "a b/c", ""]) assert.ok(K.checkRepo(bad).errors.length, bad);
});

test("argv: --skill=name, --force only when asked, -- before addresses in git", () => {
  assert.deepEqual(K.addArgv("anthropics/skills", ["pdf", "frontend-design"]), ["--no-input", "skills", "add", "anthropics/skills", "--skill=pdf", "--skill=frontend-design"]);
  assert.deepEqual(K.addArgv("anthropics/skills", [], { force: true }).slice(-1), ["--force"]);
  assert.deepEqual(K.updateArgv(["a"]), ["--no-input", "skills", "update", "a"]);
  assert.deepEqual(K.removeArgv(["a", "b"]), ["--no-input", "skills", "rm", "--force", "a", "b"]);
  assert.throws(() => K.removeArgv(["--all"]));
  assert.throws(() => K.updateArgv([]));
  const p = K.previewArgv("git://127.0.0.1/skills-repo", "/cache.git");
  assert.deepEqual(p.fetch.slice(-3), ["--", "git://127.0.0.1/skills-repo", "HEAD"]);
  assert.ok(p.fetch.includes("protocol.ext.allow=never") && p.fetch.includes("protocol.file.allow=never"));
  assert.deepEqual(K.lsRemoteArgv("anthropics/skills".replace(/^/, "https://github.com/")).slice(-3), ["--", "https://github.com/anthropics/skills", "HEAD"]);
  assert.equal(K.parseLsRemote("c82f95bc9d46711013adb11f692bcd915f559ce0\tHEAD\n"), "c82f95bc9d46711013adb11f692bcd915f559ce0");
});

test("preview: SKILL.md files and front matter (dot folders skipped)", () => {
  assert.deepEqual(K.skillFiles("README.md\nskills/a/SKILL.md\nskills/.hidden/SKILL.md\nSKILL.md\nb/skill.md\n"), ["skills/a/SKILL.md", "SKILL.md"]);
  assert.deepEqual(K.parseSkillMd("---\nname: pdf\ndescription: \"Read PDFs\"\n---\n# x", "skills/pdf/SKILL.md"), { name: "pdf", description: "Read PDFs", folder: "pdf", path: "skills/pdf/SKILL.md" });
  assert.equal(K.parseSkillMd("no front matter", "x/y/SKILL.md").name, "y");
});

test("import dry run (live format): what would come from where, what is skipped", () => {
  const d = K.parseImportDryRun(fx("skills-import-dry-run.txt"));
  assert.equal(d.total, 22);
  assert.equal(d.would.length, 22);
  assert.equal(d.would[0].from, "/home/user/.agents/skills");
  assert.equal(d.would.at(-1).from, "/home/user/.claude/skills");
  assert.equal(d.skipped.length, 21);
  assert.match(d.skipped[0].reason, /already imported from an earlier source/);
  assert.deepEqual(d.folders.filter(f => f.found).map(f => f.path), ["/home/user/.agents/skills", "/home/user/.claude/skills"]);
});

test("SKILL.md descriptions written as YAML block scalars (seen in anthropics/skills)", async () => {
  const { parseSkillMd } = await import("../mods/docker-sbx/lib/skills.js");
  assert.equal(parseSkillMd("---\nname: a-b\ndescription: >\n  Folded line one\n  and two.\nlicense: x\n---\n", "s/a-b/SKILL.md").description, "Folded line one and two.");
  assert.equal(parseSkillMd("---\nname: c\ndescription: |-\n  Literal\n  text\n---\n", "s/c/SKILL.md").description, "Literal\ntext");
  assert.equal(parseSkillMd("---\nname: d\ndescription: \"Plain\"\n---\n", "s/d/SKILL.md").description, "Plain");
  assert.equal(parseSkillMd("---\nname: e\ndescription: >\n---\n", "s/e/SKILL.md").description, null);
});
