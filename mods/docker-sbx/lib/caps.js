// Capability detection: what the installed sbx and hc can do, read from
// their own help text, never assumed from a version number. Pure.

import { compareVersions } from "./hc.js";

// Versions this release was checked against.
export const TESTED = { sbx: ["0.54.1", "0.55.0"], hc: ["0.1.23"], desktop: ["0.1.20"] };
// Below these, a feature the mod relies on is missing or known different.
export const MINIMUM = { sbx: "0.54.0", hc: "0.1.13" };

/** Command names listed in a cobra/clap help screen ("  name   description"). */
export function helpCommands(text) {
  const names = new Set();
  let inList = false;
  for (const line of String(text ?? "").split(/\r?\n/)) {
    if (/^\s*([A-Z][A-Za-z ]*Commands|Commands|Available Commands):\s*$/.test(line)) { inList = true; continue; }
    if (!inList || !line.trim()) continue;
    const m = /^\s{2,}([a-z][a-z0-9-]*)\s{2,}\S/.exec(line);
    if (m) names.add(m[1]);
    else if (/^\S/.test(line)) inList = false;
  }
  return names;
}

/** Long flags mentioned in a help screen ("--detach", "--no-progress"). */
export const helpFlags = text => new Set((String(text ?? "").match(/--[a-z][a-z0-9-]+/g) ?? []));

/**
 * help: { sbx, sbxRun, sbxSetupSsh, sbxExec, hcMachine, hcMachineAdd,
 *         sbxCreate, sbxPolicy, sbxPolicyApproval, sbxSecret, sbxMcp, sbxSkills, sbxTemplate } help texts
 * (missing ones are undefined). versions: { sbx, hc } strings.
 */
export function detectCapabilities(help = {}, versions = {}) {
  const sbxCmds = helpCommands(help.sbx);
  const runFlags = helpFlags(help.sbxRun);
  const hcMachine = helpCommands(help.hcMachine);
  const addFlags = helpFlags(help.hcMachineAdd);
  const has = (set, n) => set.has(n);
  const cap = (available, reason = null) => ({ available: !!available, reason: available ? null : reason });

  const detachFlag = runFlags.has("--detach") ? "--detach" : runFlags.has("--detached") ? "--detached" : null;
  const sbxOk = !!help.sbx;
  const hcOk = !!help.hcMachine;
  const caps = {
    list: cap(sbxOk && has(sbxCmds, "ls"), sbxOk ? "This sbx has no `ls` command." : "sbx was not found."),
    stop: cap(sbxOk && has(sbxCmds, "stop"), "This sbx has no `stop` command."),
    start: cap(sbxOk && has(sbxCmds, "run") && !!detachFlag, "This sbx cannot start a sandbox without attaching (`run --detach`)."),
    setupSsh: cap(sbxOk && has(sbxCmds, "setup") && !!help.sbxSetupSsh, "This sbx has no `setup ssh`: the *.sbx SSH endpoint is unavailable."),
    diagnose: cap(sbxOk && has(sbxCmds, "diagnose"), "This sbx has no `diagnose`."),
    register: cap(hcOk && has(hcMachine, "add"), hcOk ? "This hc cannot add machines." : "Herdr Core (hc) was not found."),
    unregister: cap(hcOk && has(hcMachine, "rm"), "This hc cannot forget machines."),
    installRemoteCore: cap(addFlags.has("--install"), "This hc cannot copy itself to a machine (`machine add --install`)."),
    updateRemoteCore: cap(hcOk && has(hcMachine, "update"), "This hc cannot update a machine's core."),
    login: cap(hcOk && has(hcMachine, "login"), "This hc has no `machine login`."),
    // Not in Core 0.1.23. If a release adds them, the mod reports it so the
    // stop workflow can switch to them.
    machineDisable: cap(hcOk && (has(hcMachine, "disable") || has(hcMachine, "suspend")), "Herdr Core has no machine disable or suspend; the mod forgets the machine on stop and adds it again on start."),
  };
  // 0.3.0 management features, each from its own help screen.
  const sub = t => helpCommands(t);
  const policy = sub(help.sbxPolicy), approval = sub(help.sbxPolicyApproval), secret = sub(help.sbxSecret), mcp = sub(help.sbxMcp), skills = sub(help.sbxSkills), template = sub(help.sbxTemplate);
  const createFlags = helpFlags(help.sbxCreate);
  Object.assign(caps, {
    create: cap(sbxOk && has(sbxCmds, "create"), "This sbx has no `create`."),
    remove: cap(sbxOk && has(sbxCmds, "rm"), "This sbx has no `rm`."),
    snapshot: cap(has(template, "save"), "This sbx can't save a sandbox as a template (`template save`)."),
    policyRules: cap(has(policy, "ls") && has(policy, "allow") && has(policy, "deny") && has(policy, "rm"), "This sbx can't list or change network rules (`policy ls/allow/deny/rm`)."),
    policyLog: cap(has(policy, "log"), "This sbx has no `policy log`."),
    policyCheck: cap(has(policy, "check"), "This sbx has no `policy check`."),
    approvals: cap(has(policy, "approval") && has(approval, "ls") && has(approval, "respond"), "This sbx has no pending-approval commands (`policy approval`)."),
    secrets: cap(has(secret, "ls") && has(secret, "set") && has(secret, "rm"), "This sbx can't manage secrets (`secret ls/set/rm`)."),
    customSecrets: cap(has(secret, "set-custom"), "This sbx has no custom secrets (`secret set-custom`)."),
    mcp: cap(has(mcp, "ls") && has(mcp, "add") && has(mcp, "rm"), "This sbx can't manage MCP servers (`mcp ls/add/rm`)."),
    mcpLoad: cap(has(mcp, "load") && has(mcp, "unload"), "This sbx can't load MCP servers into a running sandbox (`mcp load/unload`)."),
    skills: cap(has(skills, "ls") && has(skills, "add") && has(skills, "rm"), "This sbx can't manage shared skills (`skills ls/add/rm`, experimental)."),
    skillsUpdate: cap(has(skills, "update"), "This sbx has no `skills update`."),
  });
  const flags = {
    detachFlag, noProgress: runFlags.has("--no-progress"),
    create: { kit: createFlags.has("--kit"), skills: createFlags.has("--skills"), staticMcp: createFlags.has("--static-mcp"), denyNetwork: createFlags.has("--deny-network"), clone: createFlags.has("--clone"), publish: createFlags.has("--publish"), memory: createFlags.has("--memory"), cpus: createFlags.has("--cpus") },
  };

  const warnings = [];
  for (const [tool, v] of [["sbx", versions.sbx], ["hc", versions.hc]]) {
    if (!v) continue;
    if (compareVersions(v, MINIMUM[tool]) === -1) warnings.push({ code: `${tool}-too-old`, text: `${tool} ${v} is older than ${MINIMUM[tool]}, the oldest release this mod supports. Update it.` });
    else if (!TESTED[tool].includes(v.replace(/^v/, ""))) warnings.push({ code: `${tool}-untested`, text: `${tool} ${v} hasn't been tested with this mod (tested: ${TESTED[tool].join(", ")}). Features are detected from its help.` });
  }
  return { caps, flags, warnings };
}
