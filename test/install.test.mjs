import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, appendFile, copyFile, link, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { VERSION } from "../mods/docker-sbx/lib/version.js";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execute = promisify(execFile);
const root = fileURLToPath(new URL("..", import.meta.url));

// Fake hc and herdr-app first on PATH. POSIX: shell scripts. Windows (0.3.1): the installer only looks
// for .exe files, so the fakes are links to node.exe with a preload that logs the call and exits when
// node runs under one of those names (`--version` is answered by node itself, before any preload).
async function fakeTools(bin, calls, names, { log = true } = {}) {
  if (process.platform !== "win32") {
    for (const name of names) await writeFile(join(bin, name), log ? `#!/bin/sh\necho "${name} $*" >> "${calls}"\nexit 0\n` : "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    return {};
  }
  const pre = join(bin, "fake-tool.cjs");
  await writeFile(pre, `const p = require("path"), fs = require("fs");
const n = p.basename(process.execPath).replace(/\\.exe$/i, "");
if (${JSON.stringify(names)}.includes(n)) {
  ${log ? `fs.appendFileSync(${JSON.stringify(calls)}, [n, p.basename(process.argv[1] ?? ""), ...process.argv.slice(2)].join(" ") + "\\n");` : ""}
  process.exit(0);
}\n`);
  for (const name of names) await link(process.execPath, join(bin, `${name}.exe`)).catch(() => copyFile(process.execPath, join(bin, `${name}.exe`)));
  return { NODE_OPTIONS: `--require "${pre.replace(/\\/g, "/")}"` };
}

test("install, idempotent reinstall, refusal of local edits, upgrade backup, uninstall", async t => {
  const dir = await mkdtemp(join(tmpdir(), "herdr docker-sbx "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const app = join(dir, "app home"), bin = join(dir, "bin");
  await mkdir(bin, { recursive: true });
  await mkdir(join(app, "mods", "other"), { recursive: true });
  await writeFile(join(app, "mods", "other", "main.js"), "unrelated");
  await mkdir(join(app, "layouts"), { recursive: true });
  await writeFile(join(app, "layouts", "mine.json"), "{}");
  const calls = join(dir, "calls.log");
  const extra = await fakeTools(bin, calls, ["hc", "herdr-app"]);
  const env = { ...process.env, ...extra, HERDR_APP_HOME: app, PATH: bin + delimiter + process.env.PATH };
  const run = (...args) => execute(process.execPath, [join(root, "install.mjs"), ...args], { env });
  const mod = join(app, "mods", "docker-sbx");

  assert.match((await run()).stdout, new RegExp(`docker-sbx ${VERSION.replace(/\./g, "\\.")} installed .*\\(build [0-9a-f]{16}`));
  const build = JSON.parse(await readFile(join(app, "data", "docker-sbx", "build.json"), "utf8"));
  assert.equal(build.version, VERSION);
  assert.match(build.buildId, /^[0-9a-f]{16}$/);
  assert.match(build.installId, /^[0-9a-f-]{36}$/);
  assert.equal(build.host.platform, process.platform);
  assert.ok(build.commit === null || /^[0-9a-f]{40}(-modified)?$/.test(build.commit));
  assert.equal((await run("--version")).stdout.trim(), VERSION);
  const manifest = JSON.parse((await run("--print-file-manifest")).stdout);
  assert.deepEqual(JSON.parse(await readFile(join(mod, ".installed-files.json"), "utf8")), manifest);
  assert.match((await run()).stdout, /unchanged/);

  await appendFile(join(mod, "main.js"), "\n// local edit\n");
  await assert.rejects(run(), /not from a release/);
  assert.match(await readFile(join(mod, "main.js"), "utf8"), /local edit/);

  // A receipted older release upgrades with a backup.
  await writeFile(join(mod, "main.js"), "old release");
  const receipt = JSON.parse(await readFile(join(mod, ".installed-files.json"), "utf8"));
  receipt["main.js"] = (await import("node:crypto")).createHash("sha256").update("old release").digest("hex");
  await writeFile(join(mod, ".installed-files.json"), JSON.stringify(receipt));
  assert.match((await run()).stdout, /upgraded/);
  const backups = join(app, "data", "docker-sbx-backups");
  assert.equal((await readdir(backups)).length, 1);

  assert.match((await run("--uninstall")).stdout, /Not changed: sandboxes, workspaces, agent histories, Herdr machine registrations, layouts \(apart from this mod.s own button\) and other mods, and everything sbx stores \(secrets, network rules, MCP registrations, shared skills, templates\)/);
  await assert.rejects(access(mod), { code: "ENOENT" });
  assert.equal(await readFile(join(app, "mods", "other", "main.js"), "utf8"), "unrelated");
  assert.equal((await readdir(backups)).length, 2);
  assert.match((await run("--uninstall")).stdout, /already uninstalled/);

  // Reinstall after uninstall; the same files give the same build id, a new install id.
  assert.match((await run()).stdout, /installed/);
  const again = JSON.parse(await readFile(join(app, "data", "docker-sbx", "build.json"), "utf8"));
  assert.equal(again.buildId, build.buildId);
  assert.notEqual(again.installId, build.installId);
  assert.equal(await readFile(join(app, "layouts", "mine.json"), "utf8"), "{}");
  // The installer only asks hc for its version and herdr-app to check the mod: no machine, server or sandbox commands.
  const log = (await readFile(calls, "utf8")).trim().split("\n");
  assert.ok(log.every(l => /^hc --version$|^herdr-app check /.test(l)), log.join("\n"));
});

test("optional shortcut: added only when free, never replaces, removed by exact value", async () => {
  const { addShortcut, removeShortcut, chooseKey, ACTION } = await import("../mods/docker-sbx/lib/shortcut.js");
  const keys = { global: { "ctrl-shift-p": "app.palette", "ctrl-shift-t": "tab.new" }, terminal: { "ctrl-shift-c": "terminal.copy" } };
  assert.equal(chooseKey(keys, "linux"), "ctrl-shift-d");
  assert.equal(chooseKey({ global: { "cmd-shift-p": "app.palette" } }, "darwin"), "cmd-shift-d");
  assert.equal(chooseKey({}, "darwin"), "cmd-shift-d");
  const r = addShortcut(keys, "linux");
  assert.equal(r.key, "ctrl-shift-d");
  assert.equal(r.keys.global["ctrl-shift-d"], ACTION);
  assert.deepEqual(r.keys.terminal, keys.terminal);
  assert.equal(keys.global["ctrl-shift-d"], undefined, "input not mutated");
  assert.equal(addShortcut(r.keys, "linux").reason, "already");
  assert.deepEqual(addShortcut({ global: { ...keys.global, "ctrl-shift-d": "my.thing" } }, "linux"), { skip: true, reason: "taken", key: "ctrl-shift-d", by: "my.thing" });
  assert.equal(addShortcut(null, "linux").reason, "no-keys-file");
  const back = removeShortcut({ global: { ...r.keys.global, "alt-d": "my.thing" } });
  assert.deepEqual(back.removed, ["ctrl-shift-d"]);
  assert.equal(back.keys.global["alt-d"], "my.thing");
});

test("installer --add-shortcut and uninstall keep the person's keys", async t => {
  const dir = await mkdtemp(join(tmpdir(), "herdr docker-sbx keys "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const app = join(dir, "app"), bin = join(dir, "bin");
  await mkdir(bin, { recursive: true }); await mkdir(app, { recursive: true });
  const extra = await fakeTools(bin, join(dir, "calls.log"), ["hc", "herdr-app"], { log: false });
  const env = { ...process.env, ...extra, HERDR_APP_HOME: app, PATH: bin + delimiter + process.env.PATH };
  const run = (...args) => execute(process.execPath, [join(root, "install.mjs"), ...args], { env });
  assert.match((await run("--add-shortcut")).stdout, /Shortcut not added: no readable/);
  const original = { global: { "ctrl-shift-p": "app.palette", "alt-1": "space.select:1" } };
  await writeFile(join(app, "keys.json"), JSON.stringify(original));
  assert.match((await run("--add-shortcut")).stdout, /Added the shortcut ctrl-shift-d/);
  const after = JSON.parse(await readFile(join(app, "keys.json"), "utf8"));
  assert.deepEqual(after.global, { ...original.global, "ctrl-shift-d": "mod.open:docker-sbx" });
  assert.match((await run("--add-shortcut")).stdout, /already bound/);
  assert.match((await run("--uninstall")).stdout, /Removed the Docker Sandboxes shortcut ctrl-shift-d/);
  assert.deepEqual(JSON.parse(await readFile(join(app, "keys.json"), "utf8")), original);
  assert.match((await run()).stdout, /--add-shortcut/);
});
