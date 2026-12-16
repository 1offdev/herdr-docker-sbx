// Create, duplicate and delete sandboxes: validation, argv, previews.
// Pure: no "herdr" import. Every flag here is one `sbx create --help` / `sbx rm --help` (0.55.0)
// documents; see test/fixtures/sbx-0.55-help/.

import { validSandboxName } from "./sbx.js";
import { isAbsolutePath, parseMount } from "./platform.js";

// Built-in agents as Docker's sandbox skill and docs list them; the panel adds the names it finds
// in `sbx settings ls --json` (kit.shortcuts.<agent>), so new sbx agents appear without a release.
export const KNOWN_AGENTS = ["claude", "codex", "copilot", "cursor", "devin", "docker-agent", "droid", "gemini", "kiro", "opencode", "shell"];

/** Agent names from `sbx settings ls --json` ([{key, value, ...}]): the kit.shortcuts.* keys. */
export function agentsFromSettings(text) {
  let rows;
  try { rows = typeof text === "string" ? JSON.parse(text) : text; } catch { rows = null; }
  const found = Array.isArray(rows) ? rows.map(r => /^kit\.shortcuts\.([a-z0-9][a-z0-9-]*)$/.exec(r?.key ?? "")?.[1]).filter(Boolean) : [];
  return found.length ? [...new Set(found)].sort() : KNOWN_AGENTS;
}

/** A setting's value from `sbx settings ls --json`, or undefined. */
export function settingValue(text, key) {
  let rows;
  try { rows = typeof text === "string" ? JSON.parse(text) : text; } catch { return undefined; }
  return Array.isArray(rows) ? rows.find(r => r?.key === key)?.value : undefined;
}

export const SKILLS_MODES = ["default", "readonly", "readwrite", "off"];
const MEMORY = /^(\d+(?:\.\d+)?)([kmgt]?)(i?b?)$/i;
const UNITS = { "": 1 / (1024 * 1024), k: 1 / 1024, m: 1, g: 1024, t: 1024 * 1024 };

/** "8g" → MiB (number), or null. */
export function memoryMiB(v) {
  const m = MEMORY.exec(String(v ?? "").trim());
  return m ? +m[1] * UNITS[m[2].toLowerCase()] : null;
}

// ---- disk sizes (environment variables sbx create reads; there are no flags for them) --------

/** The only variables the panel ever sets for sbx, with sbx's documented defaults. */
export const DISK_ENV = { rootSize: "DOCKER_SANDBOXES_ROOT_SIZE", dockerSize: "DOCKER_SANDBOXES_DOCKER_SIZE" };
const DISK = /^(\d{1,7})\s*([mgt])(?:i?b)?$/i;

/** "40g", "40 GB", "512m" → { text: "40g", mib } (whole numbers of m, g or t only), else null. */
export function diskSize(v) {
  const m = DISK.exec(String(v ?? "").trim());
  if (!m || +m[1] === 0) return null;
  const unit = m[2].toLowerCase();
  return { text: `${+m[1]}${unit}`, mib: +m[1] * UNITS[unit] };
}

/** Environment for sbx create from a validated request: only DISK_ENV names, only diskSize() values. */
export function createEnv(n) {
  const env = {};
  for (const [k, name] of Object.entries(DISK_ENV)) { const d = n?.[k] ? diskSize(n[k]) : null; if (d) env[name] = d.text; }
  return env;
}

/** NAME=value arguments for /usr/bin/env; throws on anything createEnv wouldn't produce. */
export function envPairs(env) {
  const allowed = new Set(Object.values(DISK_ENV));
  return Object.entries(env ?? {}).map(([k, v]) => {
    if (!allowed.has(k) || !/^\d{1,7}[mgt]$/.test(String(v))) throw new Error(`refusing to set ${k}`);
    return `${k}=${v}`;
  });
}

/** A mount target inside the sandbox: absolute POSIX, no colon, no "..". */
export const validTarget = t => typeof t === "string" && /^\/[^:\x00-\x1f]*$/.test(t) && !t.split("/").includes("..");

const plain = v => typeof v === "string" && v.length > 0 && v.length <= 1024 && !/[\x00-\x1f\x7f]/.test(v) && !v.startsWith("-");

/** Kit references: local directory or ZIP, git+https/git+ssh, or an OCI reference. */
export const validKitRef = v => plain(v) && !/\s/.test(v);

/** -p spec: [[HOST_IP:]HOST_PORT:]SANDBOX_PORT[/PROTOCOL]. Returns the parts or null. */
export function parsePublish(spec) {
  const m = /^(?:(?:(\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-fA-F:]+\]):)?(\d{1,5}):)?(\d{1,5})(?:\/(tcp|udp))?$/.exec(String(spec ?? "").trim());
  if (!m) return null;
  const hostPort = m[2] ? +m[2] : null, port = +m[3];
  if (port < 1 || port > 65535 || (hostPort !== null && (hostPort < 1 || hostPort > 65535))) return null;
  return { hostIp: m[1] ?? null, hostPort, port, protocol: m[4] ?? "tcp" };
}
const LOOPBACK = ip => ip === "127.0.0.1" || ip === "[::1]" || /^127\./.test(ip ?? "");

/** One workspace as sbx takes it on the command line: HOST[:TARGET][:ro]. */
export function workspaceSpec(w) {
  return `${w.host}${w.target ? `:${w.target}` : ""}${w.readOnly ? ":ro" : ""}`;
}

/**
 * Validate a create request. o = {
 *   name, agent, workspaces: [{host, target?, readOnly?}] (first = primary; may be empty),
 *   kits: [ref], cpus, memory, template, skills, clone, staticMcp: [name] | null,
 *   denyNetwork: [pattern], publish: [spec], pullNever }
 * → { errors: [{field, text}], warnings: [{field, text, confirm?}], normalized }
 */
export function validateCreate(o, { platform, agents = KNOWN_AGENTS, existingNames = [], hostMemoryMiB = null } = {}) {
  const errors = [], warnings = [];
  const err = (field, text) => errors.push({ field, text });
  const n = String(o.name ?? "").trim();
  if (!n) err("name", "Give the sandbox a name.");
  else if (!validSandboxName(n, platform)) err("name", "2–63 letters, numbers, hyphens or periods; each part starts and ends with a letter or number; \"default\" is reserved.");
  else if (existingNames.some(x => x.toLowerCase() === n.toLowerCase())) err("name", `A sandbox named ${n} already exists.`);
  const agent = String(o.agent ?? "").trim();
  if (!agent) err("agent", "Choose an agent.");
  else if (!/^[a-z0-9][a-z0-9-]*$/.test(agent)) err("agent", "Not an agent name.");
  else if (!agents.includes(agent)) warnings.push({ field: "agent", text: `${agent} isn't in this sbx's agent list; sbx will say if it doesn't know it.` });

  const workspaces = (o.workspaces ?? []).filter(w => String(w?.host ?? "").trim()).map(w => ({ host: String(w.host).trim(), target: w.target ? String(w.target).trim() : null, readOnly: !!w.readOnly }));
  workspaces.forEach((w, i) => {
    const f = `workspace-${i}`;
    if (!isAbsolutePath(w.host, platform)) err(f, "Host folders must be absolute paths.");
    else if (/[\x00-\x1f]/.test(w.host)) err(f, "The path contains control characters.");
    // A colon after the drive letter would be read as HOST:TARGET by sbx.
    else if ((platform === "win32" ? w.host.slice(2) : w.host).includes(":")) err(f, "A host path with a colon can't be passed to sbx unambiguously.");
    if (w.target && !validTarget(w.target)) err(f, "The path inside the sandbox must be absolute (for example /workspace/data).");
    if (o.clone && i > 0 && !w.readOnly) warnings.push({ field: f, text: "With a Git clone, only the first folder is cloned; additional folders are still bind-mounted." });
  });
  if (o.clone && !workspaces.length) err("clone", "A Git clone needs a workspace folder (a Git repository).");
  const dupTargets = workspaces.map(w => w.target ?? w.host).filter((t, i, a) => a.indexOf(t) !== i);
  if (dupTargets.length) err("workspaces", `Two folders would appear at the same place inside the sandbox (${dupTargets[0]}).`);

  let cpus = null;
  if (o.cpus !== undefined && o.cpus !== null && String(o.cpus).trim() !== "") {
    cpus = Number(String(o.cpus).trim());
    if (!Number.isInteger(cpus) || cpus < 0 || cpus > 256) err("cpus", "CPUs: a whole number (0 = automatic).");
  }
  let memory = null;
  if (o.memory !== undefined && o.memory !== null && String(o.memory).trim() !== "") {
    memory = String(o.memory).trim().toLowerCase();
    const mib = memoryMiB(memory);
    if (mib === null) err("memory", "Memory: a size such as 4g or 512m.");
    else if (mib < 512) err("memory", "Memory: at least 512m (sbx's minimum).");
    else if (hostMemoryMiB && mib > hostMemoryMiB) err("memory", "Memory: more than this computer has.");
    else if (hostMemoryMiB && mib > hostMemoryMiB * 0.75) warnings.push({ field: "memory", text: "More than 75% of this computer's memory." });
  }
  const sizes = {};
  for (const [k, label, def, min] of [["rootSize", "Disk", 20 * 1024, 1024], ["dockerSize", "Docker disk", 10 * 1024, 512]]) {
    const raw = o[k] === undefined || o[k] === null ? "" : String(o[k]).trim();
    sizes[k] = null;
    if (!raw) continue;
    if (platform === "win32") { err(k, `${label}: not available on Windows yet.`); continue; }
    const d = diskSize(raw);
    if (!d) err(k, `${label}: a whole size such as 40g or 512m.`);
    else if (d.mib < min) err(k, `${label}: at least ${min >= 1024 ? `${min / 1024}g` : `${min}m`}.`);
    else if (d.mib > 16 * 1024 * 1024) err(k, `${label}: at most 16t.`);
    else {
      sizes[k] = d.text;
      if (d.mib < def) warnings.push({ field: k, text: `${label} ${d.text} is smaller than sbx's default (${def / 1024}g).` });
    }
  }
  const kits = (o.kits ?? []).map(k => String(k).trim()).filter(Boolean);
  kits.forEach((k, i) => { if (!validKitRef(k)) err(`kit-${i}`, "Not a kit reference (directory, ZIP, git+https://…, or an image reference)."); });
  if (kits.length) warnings.push({ field: "kits", text: "Kits are experimental in sbx and add software (and sometimes network rules) to the sandbox. Use kits you trust." });
  const template = o.template ? String(o.template).trim() : null;
  if (template && !validKitRef(template)) err("template", "Not an image reference.");
  const skills = SKILLS_MODES.includes(o.skills) ? o.skills : "default";
  if (skills === "readwrite") warnings.push({ field: "skills", text: "Read-write skills: this sandbox can change skills every other sandbox loads." });
  const staticMcp = Array.isArray(o.staticMcp) ? o.staticMcp.map(String).filter(Boolean) : null;
  if (staticMcp?.some(m => !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(m))) err("staticMcp", "MCP server names: letters, numbers, dots, hyphens and underscores.");
  const denyNetwork = (o.denyNetwork ?? []).map(String).map(s => s.trim()).filter(Boolean);
  denyNetwork.forEach((d, i) => { if (!plain(d) || /[\s,]/.test(d)) err(`deny-${i}`, "One host, domain pattern, IP or CIDR per entry."); });
  const publish = [];
  for (const [i, spec] of (o.publish ?? []).map(String).map(s => s.trim()).filter(Boolean).entries()) {
    const p = parsePublish(spec);
    if (!p) { err(`publish-${i}`, "Ports: SANDBOX_PORT, HOST_PORT:SANDBOX_PORT or HOST_IP:HOST_PORT:SANDBOX_PORT, optionally /udp."); continue; }
    // Loopback unless the person picked another address (which needs confirmation).
    const hostIp = p.hostIp ?? "127.0.0.1";
    if (!LOOPBACK(hostIp)) warnings.push({ field: `publish-${i}`, confirm: true, text: `Port ${p.port} would be reachable from other computers on ${hostIp}.` });
    publish.push(`${hostIp}:${p.hostPort ?? p.port}:${p.port}/${p.protocol}`);
  }
  return { errors, warnings, normalized: { name: n, agent, workspaces, kits, cpus, memory, rootSize: sizes.rootSize, dockerSize: sizes.dockerSize, template, skills, clone: !!o.clone, staticMcp, denyNetwork, publish, pullNever: !!o.pullNever } };
}

/** argv for `sbx create` from a validated request (validateCreate(...).normalized). */
export function createArgv(n) {
  if (!validSandboxName(n.name)) throw new Error("invalid sandbox name");
  const a = ["--no-input", "create", "--no-progress", "--name", n.name];
  if (n.cpus !== null && n.cpus !== undefined) a.push("--cpus", String(n.cpus));
  if (n.memory) a.push("--memory", n.memory);
  if (n.template) a.push("--template", n.template);
  if (n.pullNever) a.push("--pull", "never");
  if (n.skills && n.skills !== "default") a.push("--skills", n.skills);
  if (n.clone) a.push("--clone");
  for (const k of n.kits ?? []) a.push("--kit", k);
  if (n.staticMcp) a.push("--static-mcp", n.staticMcp.length ? n.staticMcp.join(",") : "none");
  for (const d of n.denyNetwork ?? []) a.push("--deny-network", d);
  for (const p of n.publish ?? []) a.push("--publish", p);
  // "--" ends the flags: a folder named like a flag stays a folder.
  a.push("--", n.agent, ...(n.workspaces ?? []).map(workspaceSpec));
  return a;
}

/** Lines for the confirmation summary. Host paths are on this computer; targets inside the sandbox. */
export function createSummary(n, { home } = {}) {
  // Home shortened on host paths only, and only on a path boundary.
  const h = home ? String(home).replace(/[\\/]+$/, "") : null;
  const short = p => (h && (p === h || p.startsWith(h + "/") || p.startsWith(h + "\\")) ? "~" + p.slice(h.length) : p);
  const lines = [`Name: ${n.name}`, `Agent: ${n.agent}`];
  if (!n.workspaces.length) lines.push("Workspace: none (the agent starts in an empty folder inside the sandbox)");
  n.workspaces.forEach((w, i) => lines.push(`${i === 0 ? "Workspace" : "Also mounted"}: ${short(w.host)} (this computer) → ${w.target ?? `${w.host} (same path inside the sandbox)`}${w.readOnly ? ", read-only" : ", read-write"}${i === 0 && n.clone ? ", as a private Git clone" : ""}`));
  lines.push(`Resources: ${n.cpus ? `${n.cpus} CPUs` : "CPUs automatic"}, ${n.memory ? `${n.memory} memory` : "memory default (half of this computer's, 512 MiB–32 GiB)"}`);
  if (n.rootSize || n.dockerSize) lines.push(`Disks: ${n.rootSize ? `${n.rootSize} disk` : "disk default (20g)"}, ${n.dockerSize ? `${n.dockerSize} Docker disk` : "Docker disk default (sandbox.disk.dockerVolume, 10g unless changed)"}`);
  if (n.kits.length) lines.push(`Kits: ${n.kits.join(", ")}`);
  if (n.template) lines.push(`Template: ${n.template}${n.pullNever ? " (local image, not pulled)" : ""}`);
  lines.push(`Shared skills: ${n.skills === "default" ? "sbx default (skills.defaultMode)" : n.skills}`);
  if (n.staticMcp) lines.push(`MCP: static set ${n.staticMcp.length ? n.staticMcp.join(", ") : "none"}`); else lines.push("MCP: dynamic (no servers pre-loaded)");
  if (n.denyNetwork.length) lines.push(`Blocked for this sandbox: ${n.denyNetwork.join(", ")}`);
  if (n.publish.length) lines.push(`Published ports: ${n.publish.join(", ")}`);
  return lines;
}

// ---- duplicate ------------------------------------------------------------------------------

/** `sbx inspect --json`, tolerant of fields older/newer releases add or drop. */
export function parseInspect(text) {
  const d = typeof text === "string" ? JSON.parse(text) : text;
  const mounts = Array.isArray(d?.host_mounts) ? d.host_mounts : [];
  const num = (...vals) => vals.map(Number).find(v => Number.isFinite(v) && v > 0) ?? null;
  return {
    name: String(d?.name ?? ""), id: d?.id ?? null, agent: typeof d?.agent === "string" ? d.agent : null,
    kits: Array.isArray(d?.kits) ? d.kits.map(String) : [], state: d?.state ?? null, workspace: d?.workspace ?? null,
    mounts: mounts.map(m => ({ host: String(m.host_path ?? m.host ?? ""), target: String(m.container_target ?? m.target ?? ""), readOnly: !!(m.read_only ?? m.readOnly) })).filter(m => m.host),
    runtimeMounts: Array.isArray(d?.runtime_mounts) ? d.runtime_mounts : [],
    policyScope: d?.network_policy?.scope ?? null, mcpMode: d?.mcp_mode ?? null,
    staticMcp: Array.isArray(d?.static_mcp) ? d.static_mcp.map(String) : Array.isArray(d?.mcp_servers) ? d.mcp_servers.map(x => String(x?.name ?? x)) : null,
    cpus: num(d?.cpus, d?.resources?.cpus), memory: d?.memory ?? d?.resources?.memory ?? null,
    sessions: Number(d?.sessions ?? 0) || 0, clone: !!(d?.clone ?? d?.git_clone), createdVersion: d?.created_version ?? null,
    workingDir: d?.effective_working_dir ?? d?.working_dir ?? null,
  };
}

const ruleProtocols = r => [...new Set((r.actions ?? []).map(a => /:(tcp|udp)$/.exec(a)?.[1]).filter(Boolean))];

/**
 * What a duplicate copies, what it doesn't, and how.
 * src: parseInspect(); rules: parsePolicy(...).rules for the source sandbox (sandbox-scoped only are
 * copied); secrets: parseSecrets(...) entries scoped to the source; ports: published port specs.
 * → { options (for validateCreate), copied: [text], notCopied: [text], afterCreate: [{argv, text}] }
 */
export function planDuplicate(src, { name, workspace = null, rules = [], secrets = [], ports = [], snapshotTag = null, copyApproved = true } = {}) {
  const copied = [], notCopied = [], afterCreate = [];
  const mounts = src.mounts.slice();
  const primary = mounts.find(m => m.host === src.workspace) ?? mounts[0] ?? null;
  const others = mounts.filter(m => m !== primary);
  const ws = [];
  if (workspace) ws.push({ host: workspace, target: null, readOnly: false });
  else if (primary) ws.push({ host: primary.host, target: primary.target && primary.target !== primary.host ? primary.target : null, readOnly: primary.readOnly });
  for (const m of others) ws.push({ host: m.host, target: m.target && m.target !== m.host ? m.target : null, readOnly: m.readOnly });
  copied.push(`Agent: ${src.agent ?? "unknown"}`);
  if (ws.length) copied.push(`Workspace folders (${ws.length}), with the same read-only settings${workspace ? "; the main folder is the one you chose" : ""}. The folders are shared, not copied: both sandboxes see the same files.`);
  const mixins = src.kits.slice(1);
  if (mixins.length) copied.push(`Kits: ${mixins.length} additional kit${mixins.length > 1 ? "s" : ""}, pinned to the exact versions the source uses.`);
  if (src.cpus) copied.push(`CPUs: ${src.cpus}`);
  if (src.memory) copied.push(`Memory: ${src.memory}`);
  if (!src.cpus && !src.memory) notCopied.push("Resource limits: sbx inspect doesn't report them for this sandbox; the copy uses sbx's defaults (set them below if needed).");
  // The source's own rules only: another sandbox's rules are never copied, whatever the caller passed.
  const own = r => (r.sandbox ?? (r.appliesTo && r.appliesTo !== "all" ? r.appliesTo : null)) === src.name;
  const mine = rules.filter(r => r.scope === "sandbox" && own(r) && r.editable !== false && r.resourceType === "network");
  const deny = mine.filter(r => r.decision === "deny");
  const allow = mine.filter(r => r.decision === "allow" && (copyApproved || r.createdVia !== "approval"));
  const httpRules = mine.filter(r => r.http);
  if (deny.length) copied.push(`Network: ${deny.length} block rule${deny.length > 1 ? "s" : ""} for this sandbox (added at creation).`);
  if (allow.length) {
    copied.push(`Network: ${allow.length} allow rule${allow.length > 1 ? "s" : ""} for this sandbox (added after creation)${allow.some(r => r.createdVia === "approval") ? ", including destinations you approved" : ""}.`);
    for (const r of allow.filter(r => !r.http)) {
      const protos = ruleProtocols(r);
      afterCreate.push({ argv: ["--no-input", "policy", "allow", "network", "--sandbox", name, ...(protos.length ? ["--protocol", protos.join(",")] : []), r.resources.join(",")], text: `Allow ${r.resources.join(", ")}` });
    }
  }
  notCopied.push("Disk sizes: sbx doesn't report them, so the copy gets sbx's defaults unless you set Disk or Docker disk below.");
  // Observed with sbx 0.55: the snapshot (template save) holds the sandbox's own files, not its Docker disk.
  notCopied.push("Docker inside the sandbox (its images, containers and volumes in /var/lib/docker): not copied, even with the filesystem snapshot. The copy starts with an empty Docker disk; pull or build images again, and export volume data you need first.");
  if (httpRules.length) notCopied.push(`HTTP method/path rules (${httpRules.length}): add them again under Network.`);
  notCopied.push("Global network rules aren't copied: they already apply to every sandbox.");
  const scoped = secrets.filter(s => s.scope === "sandbox" && s.sandbox === src.name);
  if (scoped.length) notCopied.push(`Secrets for this sandbox (${scoped.map(s => s.label).join(", ")}): values are never copied. Set them again under Secrets; global secrets already apply.`);
  else notCopied.push("Secrets: values are never copied. Global secrets already apply to the copy.");
  // sbx 0.55 (live): a static sandbox still accepts `mcp load`, and inspect's mcp_servers lists the
  // static set and later loads together, so the copy gets everything listed as its static set.
  if (src.mcpMode === "static" && src.staticMcp) copied.push(`MCP: a static server set made of what sbx inspect lists for the source (${src.staticMcp.length ? src.staticMcp.join(", ") : "none"}). sbx lists the original set and servers loaded later together, so this may include later loads.`);
  else if (src.mcpMode === "static") notCopied.push("MCP: the source uses a static server set that sbx inspect doesn't list; choose it again.");
  else copied.push(`MCP: dynamic mode, like the source.${src.staticMcp?.length ? ` Servers loaded into the source (${src.staticMcp.join(", ")}) aren't loaded into the copy; load them under MCP.` : ""}`);
  if (ports.length) notCopied.push(`Published ports (${ports.join(", ")}): not copied, since the host ports are taken by the source. Publish other host ports after creating.`);
  if (src.clone) notCopied.push("The source runs on a private Git clone; choose \"Git clone\" again if you want that.");
  if (snapshotTag) copied.push(`Filesystem: a snapshot of the source (sbx template save → ${snapshotTag}). It includes everything inside the sandbox: installed tools, agent conversation history and any sign-in files stored there. Docker only snapshots a stopped sandbox, so the source is stopped first and stays stopped.`);
  else notCopied.push("Filesystem inside the sandbox (installed tools, agent history, sign-in files): not copied. The copy starts fresh from the agent's image.");
  const options = {
    name, agent: src.agent ?? "", workspaces: ws, kits: mixins, cpus: src.cpus ?? null, memory: src.memory ?? null,
    template: snapshotTag, pullNever: !!snapshotTag, skills: "default", clone: false,
    staticMcp: src.mcpMode === "static" && src.staticMcp ? src.staticMcp : null,
    denyNetwork: deny.filter(r => !r.http).flatMap(r => r.resources), publish: [],
  };
  return { options, copied, notCopied, afterCreate };
}

/** A local template tag for a filesystem snapshot: hds-copy-<source>:<timestamp>. */
export const snapshotTag = (source, now = new Date()) => `hds-copy-${String(source).toLowerCase().replace(/[^a-z0-9-]/g, "-")}:${now.toISOString().replace(/[-:]/g, "").slice(0, 15).toLowerCase()}`;
export const templateSaveArgv = (source, tag) => ["--no-input", "template", "save", source, tag];

// ---- delete ---------------------------------------------------------------------------------

/**
 * What deleting a sandbox removes and keeps, from what sbx documents and what the panel knows.
 * row: model row (lifecycle, registration, sessions, workspaces); info: parseInspect() or null.
 */
export function deletePlan(row, info = null, { secrets = [], rules = [] } = {}) {
  const removes = [
    "The sandbox and everything inside it: installed tools, files outside the workspace folders, agent conversation histories and sign-in state stored in the sandbox.",
  ];
  if (info?.clone) removes.push("Its private Git clone, including commits you haven't fetched with git fetch sandbox-" + row.name + ".");
  const scopedSecrets = secrets.filter(s => s.scope === "sandbox");
  const scopedRules = rules.filter(r => r.scope === "sandbox");
  const keeps = [
    `Workspace folders on this computer (${(row.workspaces ?? []).length || "none"}): sbx doesn't delete bind-mounted host files.`,
    "Global network rules, global secrets, MCP registrations and shared skills.",
  ];
  const unknown = [];
  if (scopedSecrets.length || scopedRules.length) unknown.push(`Rules and secrets scoped to ${row.name} (${scopedRules.length} rule${scopedRules.length === 1 ? "" : "s"}, ${scopedSecrets.length} secret${scopedSecrets.length === 1 ? "" : "s"}): sbx doesn't document whether rm removes them; the panel lists what remains afterwards.`);
  const herdr = row.registration?.machine ? `Herdr machine "${row.registration.machine}" is removed first, so Herdr doesn't try to reconnect.` : null;
  const sessions = row.sessions?.terminals ? `${row.sessions.terminals} Herdr terminal${row.sessions.terminals > 1 ? "s" : ""}${row.sessions.agents ? ` (${row.sessions.agents} agent${row.sessions.agents > 1 ? "s" : ""}${row.sessions.working ? `, ${row.sessions.working} working` : ""})` : ""} in this sandbox will end.` : null;
  return { removes, keeps, unknown, herdr, sessions, running: row.lifecycle === "running" };
}

/** `sbx rm` argv: --force is needed for a running sandbox or one with an open SSH connection; the
 *  panel only passes it after its own confirmation. */
export const removeArgv = name => {
  if (!validSandboxName(name)) throw new Error("invalid sandbox name");
  return ["--no-input", "rm", "--force", name];
};

/** Mounts from `sbx ls --json` ("HOST:GUEST[:ro]"), for rows that weren't inspected. */
export const mountsFromList = list => (list ?? []).map(parseMount).filter(Boolean);
