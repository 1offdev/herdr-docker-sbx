#!/usr/bin/env node
// Install, upgrade or uninstall the Docker Sandboxes mod for Herdr Desktop.
//   npx --yes github:1offdev/herdr-docker-sbx               install or upgrade
//   npx --yes github:1offdev/herdr-docker-sbx --uninstall   remove (keeps a backup)
// Conventions follow herdr-local-browser: a hash receipt identifies our own
// files, upgrades keep the previous copy under data/docker-sbx-backups/, and
// local edits are never overwritten. The installer never touches sandboxes,
// Herdr machine registrations, layouts, workspaces or credentials.
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { executableName, toolFolders } from "./mods/docker-sbx/lib/platform.js";
import { VERSION } from "./mods/docker-sbx/lib/version.js";
import { addShortcut, removeShortcut } from "./mods/docker-sbx/lib/shortcut.js";
import { formatLayout, removeButton, removeToolbar } from "./mods/docker-sbx/lib/toolbar.js";

const mod = "docker-sbx";
const packageDir = path.dirname(fileURLToPath(import.meta.url));
const source = path.join(packageDir, "mods", mod);
const configRoot = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
const appHome = path.resolve(process.env.HERDR_APP_HOME || path.join(configRoot, "herdr-app"));
const destination = path.join(appHome, "mods", mod);
const generated = new Set(["herdr.d.ts", "gpui-kit.d.ts", "jsconfig.json"]);
const receiptName = ".installed-files.json";
const env = { ...process.env, HERDR_APP_HOME: appHome,
  PATH: [process.env.PATH, ...toolFolders(process.platform, process.env, os.homedir(), path.join)].filter(Boolean).join(path.delimiter) };

function cli(file, args) {
  try {
    return execFileSync(file, args, { encoding: "utf8", env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    if (e.code === "ENOENT") throw new Error(`Install ${path.basename(file)} and make it available on PATH.`);
    throw new Error(`${path.basename(file)} ${args[0]} failed. ${e.stderr?.trim() || e.stdout?.trim() || e.message}`);
  }
}

function findExecutable(base) {
  const name = executableName(base, process.platform);
  for (const dir of env.PATH.split(path.delimiter)) {
    const folder = process.platform === "win32" ? dir.replace(/^"(.*)"$/, "$1") : dir;
    if (!folder || !path.isAbsolute(folder)) continue;
    const candidate = path.join(folder, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch { /* next */ }
  }
  return null;
}

function files(folder, parent = "") {
  const hashes = Object.create(null);
  for (const entry of fs.readdirSync(path.join(folder, parent), { withFileTypes: true })) {
    if (entry.name === ".DS_Store" || generated.has(entry.name) || (!parent && entry.name === receiptName)) continue;
    const rel = parent ? parent + "/" + entry.name : entry.name;
    if (entry.isDirectory()) Object.assign(hashes, files(folder, rel));
    else if (entry.isFile()) hashes[rel] = createHash("sha256").update(fs.readFileSync(path.join(folder, rel))).digest("hex");
    else throw new Error(`Unexpected entry in the mod folder: ${rel}`);
  }
  return hashes;
}

const equal = (a, b) => !!b && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => a[k] === b[k]);
const receipt = hashes => JSON.stringify(hashes, null, 2) + "\n";

async function move(from, to) {
  for (let attempt = 0; ; attempt++) {
    try { fs.renameSync(from, to); return; }
    catch (error) {
      // Windows may briefly hold a handle on new files (indexers, antivirus).
      if (process.platform !== "win32" || attempt === 6 || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
      await wait(50 * (attempt + 1));
    }
  }
}

function backupPath(prefix) {
  const backups = path.join(appHome, "data", `${mod}-backups`);
  fs.mkdirSync(backups, { recursive: true });
  return path.join(fs.mkdtempSync(path.join(backups, prefix)), mod);
}

async function installFiles() {
  const wanted = files(source);
  if (fs.existsSync(destination)) {
    if (!fs.lstatSync(destination).isDirectory()) throw new Error(`Move the existing entry at ${destination} before installing.`);
    const installed = files(destination);
    if (equal(installed, wanted)) {
      fs.writeFileSync(path.join(destination, receiptName), receipt(wanted));
      return "unchanged";
    }
    const known = path.join(destination, receiptName);
    if (!fs.existsSync(known) || !equal(installed, JSON.parse(fs.readFileSync(known, "utf8")))) {
      throw new Error(`The mod at ${destination} contains changes that are not from a release. Move it aside, then rerun.`);
    }
  }
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const stage = fs.mkdtempSync(path.join(appHome, `.${mod}-stage-`));
  let backup;
  try {
    for (const rel of Object.keys(wanted)) {
      fs.mkdirSync(path.dirname(path.join(stage, rel)), { recursive: true });
      fs.copyFileSync(path.join(source, rel), path.join(stage, rel));
    }
    fs.writeFileSync(path.join(stage, receiptName), receipt(wanted));
    if (fs.existsSync(destination)) {
      for (const g of generated) {
        const f = path.join(destination, g);
        if (fs.existsSync(f)) fs.cpSync(f, path.join(stage, g), { verbatimSymlinks: true });
      }
      backup = backupPath("update-");
      await move(destination, backup);
    }
    try { await move(stage, destination); }
    catch (error) {
      if (backup && !fs.existsSync(destination)) await move(backup, destination);
      throw error;
    }
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
  return backup ? `upgraded (previous version saved in ${backup})` : "installed";
}

// The desktop launch PATH can be shorter than a shell's: record where the tools are.
function recordTools() {
  const found = Object.fromEntries(["hc", "herdr-app", "sbx", "ssh", "git", "gh"].map(t => [t, findExecutable(t)]));
  const folder = path.join(appHome, "data", mod);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "tools.json"), JSON.stringify({ node: process.execPath, ...found }, null, 2) + "\n");
  return found;
}

// Build metadata for the panel's Diagnostics: which files, from which commit, installed when.
function commitOf() {
  if (process.env.HERDR_DOCKER_SBX_COMMIT && /^[0-9a-f]{7,40}$/.test(process.env.HERDR_DOCKER_SBX_COMMIT)) return process.env.HERDR_DOCKER_SBX_COMMIT;
  if (!fs.existsSync(path.join(packageDir, ".git"))) return null;
  try {
    const sha = execFileSync("git", ["-C", packageDir, "rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim();
    const dirty = execFileSync("git", ["-C", packageDir, "status", "--porcelain", "--", "mods/docker-sbx"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim();
    return /^[0-9a-f]{40}$/.test(sha) ? sha + (dirty ? "-modified" : "") : null;
  } catch { return null; }
}

function recordBuild() {
  const manifest = receipt(files(source));
  const build = {
    product: "herdr-docker-sbx", version: VERSION, commit: commitOf(),
    buildId: createHash("sha256").update(manifest).digest("hex").slice(0, 16),
    installId: randomUUID(), installedAt: new Date().toISOString(),
    host: { platform: process.platform, arch: process.arch }, node: process.versions.node,
  };
  const folder = path.join(appHome, "data", mod);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "build.json"), JSON.stringify(build, null, 2) + "\n");
  return build;
}

async function install() {
  if (Number(process.versions.node.split(".")[0]) < 22) throw new Error("Install Node.js 22 or later.");
  if (!["darwin", "linux", "win32"].includes(process.platform)) throw new Error("This mod supports macOS, Linux and Windows.");
  const desktop = findExecutable("herdr-app");
  const core = findExecutable("hc") || findExecutable("herdr-core");
  if (!desktop || !core) throw new Error("Install Herdr Desktop and Herdr Core (hc), or add their folders to PATH.");
  cli(core, ["--version"]);
  cli(desktop, ["check", source]);
  const result = await installFiles();
  const tools = recordTools();
  const build = recordBuild();
  console.log(`docker-sbx ${VERSION} ${result} in ${destination} (build ${build.buildId}${build.commit ? `, commit ${build.commit.slice(0, 12)}${build.commit.endsWith("-modified") ? " (modified)" : ""}` : ""}).`);
  if (!tools.sbx) console.log("Note: sbx (Docker Sandboxes) was not found on PATH. Install it, then rerun this installer.");
  console.log(`Open it from the Herdr command palette (${process.platform === "darwin" ? "Cmd" : "Ctrl"}+Shift+P), then type "Docker Sandboxes".`);
  if (!addShortcutRequested) console.log("Optional: rerun with --add-shortcut for a keyboard shortcut (only added if the key is free).");
}

// Opt-in (--add-shortcut): never replaces a key the person uses; keeps a copy of keys.json first.
function addKey() {
  const file = path.join(appHome, "keys.json");
  let keys = null;
  try { keys = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* missing or unreadable */ }
  const r = addShortcut(keys, process.platform);
  if (r.skip) {
    const why = { "no-keys-file": `no readable ${file}; open Herdr Desktop once, then rerun`, already: `already bound to ${r.key}`, taken: `${r.key} is already used for "${r.by}"; nothing was changed` }[r.reason];
    console.log(`Shortcut not added: ${why}.`);
    return;
  }
  const backup = backupPath("keys-");
  fs.mkdirSync(path.dirname(backup), { recursive: true });
  fs.copyFileSync(file, backup + ".json");
  fs.writeFileSync(file, JSON.stringify(r.keys, null, 2) + "\n");
  console.log(`Added the shortcut ${r.key} for Docker Sandboxes to ${file} (previous file saved as ${backup}.json).`);
  console.log("Note: Herdr now treats keys.json as edited by you, so new default shortcuts in later Herdr releases must be added by hand.");
}

function removeKey() {
  const file = path.join(appHome, "keys.json");
  let keys;
  try { keys = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return; }
  const r = removeShortcut(keys);
  if (!r.removed.length) return;
  fs.writeFileSync(file, JSON.stringify(r.keys, null, 2) + "\n");
  console.log(`Removed the Docker Sandboxes shortcut ${r.removed.join(", ")} from ${file}.`);
}

// The panel may have added its floating button to the person's own layouts; take out exactly that
// block (keeping a copy of each file changed), so no layout points at a mod that's gone.
function removeButtons() {
  const folder = path.join(appHome, "layouts");
  let names = [];
  try { names = fs.readdirSync(folder).filter(n => n.endsWith(".json")); } catch { return; }
  for (const n of names) {
    const file = path.join(folder, n);
    let text, layout;
    try { text = fs.readFileSync(file, "utf8"); layout = JSON.parse(text); } catch { continue; }
    const a = removeButton(layout), b = removeToolbar(a.layout);
    const r = { layout: b.layout, removed: a.removed || b.removed };
    if (!r.removed) continue;
    const backup = backupPath("layout-");
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    fs.copyFileSync(file, `${backup}-${n}`);
    fs.writeFileSync(file, formatLayout(r.layout));
    console.log(`Removed the Docker Sandboxes button from ${file} (previous file saved as ${backup}-${n}).`);
  }
}

async function uninstall() {
  const installed = fs.lstatSync(destination, { throwIfNoEntry: false });
  if (!installed) { console.log(`${mod} is already uninstalled.`); return; }
  if (!installed.isDirectory() && !installed.isSymbolicLink()) throw new Error(`Expected a mod directory or link at ${destination}.`);
  const backup = backupPath("uninstalled-");
  await move(destination, backup);
  console.log(`Uninstalled ${mod}. The mod was saved in ${backup}.`);
  removeKey();
  removeButtons();
  console.log("Not changed: sandboxes, workspaces, agent histories, Herdr machine registrations, layouts (apart from this mod's own button) and other mods, and everything sbx stores (secrets, network rules, MCP registrations, shared skills, templates).");
}

let addShortcutRequested = false;
try {
  const args = process.argv.slice(2);
  if (!args.length) await install();
  else if (args.length === 1 && args[0] === "--add-shortcut") { addShortcutRequested = true; await install(); addKey(); }
  else if (args.length === 1 && args[0] === "--remove-shortcut") removeKey();
  else if (args.length === 1 && args[0] === "--uninstall") await uninstall();
  else if (args.length === 1 && args[0] === "--print-file-manifest") process.stdout.write(receipt(files(source)));
  else if (args.length === 1 && args[0] === "--version") console.log(VERSION);
  else if (args.length === 1 && ["--help", "-h"].includes(args[0])) {
    console.log("Run with no arguments to install or upgrade the Docker Sandboxes mod in Herdr Desktop.");
    console.log("Run with --uninstall to remove it (a backup is kept; sandboxes and machines are untouched).");
    console.log("Run with --add-shortcut to install and add an optional keyboard shortcut (never replaces one you use); --remove-shortcut removes it.");
  } else throw new Error("Unknown installer argument. Use --help for usage.");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
