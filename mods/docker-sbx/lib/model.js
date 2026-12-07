// The panel's model: one row per sandbox, with Docker's lifecycle state kept
// apart from Herdr's registration, its connection and the sessions on it.
// A running sandbox is not necessarily in Herdr; a registered machine is not
// necessarily running. Pure.

import { agentKey, canResume, sandboxFolder } from "./agents.js";
import { compareVersions, isSbxExecVia, machineForSandbox, sandboxOfTarget } from "./hc.js";

export const LIFECYCLE_LABEL = {
  running: "Running", stopped: "Stopped", starting: "Starting", stopping: "Stopping",
  unresponsive: "Not responding", error: "Error", unknown: "Unknown",
};
export const CONNECTION_LABEL = {
  connected: "Connected", connecting: "Connecting", needs_login: "Needs login", unreachable: "Unreachable",
};
export const FILTERS = [
  { id: "all", label: "All" },
  { id: "running", label: "Running" },
  { id: "stopped", label: "Stopped" },
  { id: "herdr", label: "In Herdr" },
  { id: "attention", label: "Needs attention" },
];
export const SORTS = [
  { id: "name", label: "Name" },
  { id: "state", label: "State" },
  { id: "recent", label: "Recently used" },
];

/**
 * input: {
 *   sandboxes: parseList(...), machines: parseMachines(...),
 *   spaces, agents, terminals: herdr live data (may be empty),
 *   managed: {[sandbox]: {machine: {name, target, via, session}, removedAt, stoppedAt}} (localStorage),
 *   localHc: "0.1.23" | null,
 * }
 */
export function buildRows(input) {
  const { sandboxes = [], machines = [], spaces = [], agents = [], terminals = [], managed = {}, localHc = null } = input;
  return sandboxes.map(s => {
    const key = agentKey(s.agent);
    const found = machineForSandbox(machines, s.name);
    const record = managed[s.name] ?? null;
    const warnings = [];
    let registration;
    if (found?.match === "ssh-target") registration = { kind: "ssh", machine: found.machine.name };
    else if (found?.match === "via-sbx-exec") {
      registration = { kind: "via-sbx-exec", machine: found.machine.name };
      warnings.push({ code: "via-sbx-exec", text: `Herdr reaches this sandbox with "sbx exec" (--via). sbx starts a stopped sandbox for every exec, so Herdr's reconnect wakes it. Use Repair to switch to the standard SSH registration.` });
    } else if (found?.match === "name-other-target") {
      registration = { kind: "conflict", machine: found.machine.name };
      warnings.push({ code: "name-conflict", text: `A Herdr machine named "${found.machine.name}" already exists and points elsewhere (${found.machine.via ? "a --via command" : found.machine.target}). It is left unchanged; rename or remove it in Settings → Machines to register this sandbox.` });
    } else if (record?.machine) registration = { kind: "paused", machine: record.machine.name };
    else registration = { kind: "none", machine: null };

    const m = found && found.match !== "name-other-target" ? found.machine : null;
    const connection = m ? (CONNECTION_LABEL[m.state] ? m.state : "unknown") : null;
    if (m && s.status === "running" && (m.state === "unreachable" || m.state === "needs_login")) {
      warnings.push({ code: `machine-${m.state}`, text: m.state === "needs_login" ? `Herdr needs a login for "${m.name}". Use Repair.` : `Herdr can't reach "${m.name}"${m.why ? `: ${m.why}` : "."}` });
    }
    if (m && s.status === "stopped" && registration.kind === "ssh") {
      warnings.push({ code: "registered-while-stopped", text: `Herdr still has "${m.name}" and redials it about every 30 seconds while the sandbox is stopped, which can start it again. Stopping from this panel forgets the machine first.` });
    }
    if (m?.version && localHc && compareVersions(m.version, localHc) === -1) {
      warnings.push({ code: "remote-core-old", text: `The sandbox runs Herdr Core ${m.version}; this computer has ${localHc}. Use Repair to update it.` });
    }
    if (s.status === "unresponsive") warnings.push({ code: "unresponsive", text: "Docker reports the sandbox as running but not responding." });
    if (m?.state === "unreachable" && /a different core answers there/.test(m.why ?? "")) {
      warnings.push({ code: "machine-rebuilt", text: `A different Herdr Core answers for "${m.name}" (the sandbox was recreated). Use Repair to forget the old identity and add it again.` });
    }
    if (registration.kind === "paused" && (s.status === "running" || s.status === "unresponsive")) {
      warnings.push({ code: "interrupted", text: `This panel removed "${record.machine.name}" from Herdr for a stop that didn't finish, and the sandbox is running. Use Restore to add it back.` });
    }

    const machineName = m?.name ?? null;
    const onMachine = machineName ? terminals.filter(t => typeof t?.address === "string" && t.address.startsWith(machineName + "/")) : [];
    // Terminals here that a terminal elsewhere started (`hc run --on`): Herdr lets them read and
    // type into that parent. Parents on this computer come as bare IDs (Desktop maps them).
    const linked = onMachine.filter(t => t.state !== "finished" && typeof t.parent === "string" && t.parent && !t.parent.startsWith(machineName + "/"));
    if (linked.length) {
      const host = linked.filter(t => !t.parent.includes("/"));
      const where = host.length === linked.length ? "a terminal on this computer" : host.length ? "terminals on this computer or another machine" : `a terminal on ${linked[0].parent.split("/")[0]}`;
      warnings.push({ code: "parent-link", text: `${linked.length === 1 ? `Terminal ${linked[0].address} in this sandbox was` : `${linked.length} terminals in this sandbox (${linked.slice(0, 3).map(t => t.address).join(", ")}) were`} started from ${where} with "hc run --on". Herdr lets it read and type into the terminal that started it; if that is a shell, the sandbox can run commands outside it. Close it when done, or start sandbox work with "hc run --on ${machineName} --no-parent".`, terminals: linked.map(t => ({ address: t.address, parent: t.parent })) });
    }
    const agentsHere = machineName ? agents.filter(a => typeof a?.address === "string" && a.address.startsWith(machineName + "/")) : [];
    const sessions = {
      spaces: machineName ? spaces.filter(sp => sp.machine === machineName).length : 0,
      terminals: onMachine.length,
      agents: agentsHere.length,
      working: agentsHere.filter(a => a.status === "working").length,
      blocked: agentsHere.filter(a => a.status === "blocked").length,
    };
    return {
      name: s.name,
      agent: s.agent,
      agentKey: key,
      resumable: canResume(key),
      workspaces: s.workspaces,
      folder: sandboxFolder(s),
      lastUsedAt: s.lastUsedAt,
      createdAt: s.createdAt ?? null,
      lifecycle: s.status,
      statusText: s.statusText,
      registration,
      machine: m,
      connection,
      sessions,
      warnings,
      sandbox: s,
    };
  });
}

/** Machines that point at a <name>.sbx sandbox that no longer exists. */
export function staleRegistrations(machines, sandboxes) {
  const names = new Set(sandboxes.map(s => s.name));
  return machines.filter(m => {
    const target = m.via ? null : sandboxOfTarget(m.target);
    if (target) return !names.has(target);
    return m.via && isSbxExecVia(m) && !sandboxes.some(s => isSbxExecVia(m, s.name));
  }).map(m => ({ machine: m.name, target: m.via ? "sbx exec (--via)" : m.target, state: m.state }));
}

export const needsAttention = r => r.warnings.length > 0 || r.lifecycle === "error";

export function filterRows(rows, { query = "", filter = "all" } = {}) {
  const q = query.trim().toLowerCase();
  return rows.filter(r => {
    if (filter === "running" && !["running", "starting", "unresponsive"].includes(r.lifecycle)) return false;
    if (filter === "stopped" && !["stopped", "stopping"].includes(r.lifecycle)) return false;
    if (filter === "herdr" && !["ssh", "via-sbx-exec", "paused"].includes(r.registration.kind)) return false;
    if (filter === "attention" && !needsAttention(r)) return false;
    if (!q) return true;
    return [r.name, r.agent, r.registration.machine, ...r.workspaces].some(v => typeof v === "string" && v.toLowerCase().includes(q));
  });
}

const STATE_ORDER = { running: 0, unresponsive: 1, starting: 2, stopping: 3, error: 4, stopped: 5, unknown: 6 };
export function sortRows(rows, by = "name") {
  const byName = (a, b) => a.name.localeCompare(b.name);
  const cmp = {
    name: byName,
    state: (a, b) => (STATE_ORDER[a.lifecycle] ?? 9) - (STATE_ORDER[b.lifecycle] ?? 9) || byName(a, b),
    recent: (a, b) => String(b.lastUsedAt ?? "").localeCompare(String(a.lastUsedAt ?? "")) || byName(a, b),
  }[by] ?? byName;
  return [...rows].sort(cmp);
}

export function summarize(rows) {
  return {
    total: rows.length,
    running: rows.filter(r => r.lifecycle === "running").length,
    inHerdr: rows.filter(r => r.registration.kind === "ssh" || r.registration.kind === "via-sbx-exec").length,
    attention: rows.filter(needsAttention).length,
  };
}

/**
 * Which actions a row offers now, each {id, label, enabled, reason}.
 * caps: detectCapabilities().caps. busy: an operation is running on this row.
 */
export function rowActions(r, caps = {}, busy = false) {
  const on = (id, label, enabled, reason) => ({ id, label, enabled: !busy && !!enabled, reason: busy ? "Another action is running on this sandbox." : enabled ? null : reason });
  const capOk = c => caps[c]?.available !== false;
  const running = r.lifecycle === "running";
  const stopped = r.lifecycle === "stopped";
  const registered = r.registration.kind === "ssh" || r.registration.kind === "via-sbx-exec";
  const connected = registered && r.connection === "connected";
  const out = [];
  if (stopped) out.push(on("start", "Start", capOk("start"), caps.start?.reason ?? "Start isn't available."));
  if (running || r.lifecycle === "unresponsive") {
    out.push(on("stop", "Stop", capOk("stop"), caps.stop?.reason));
    out.push(on("restart", "Restart", capOk("stop") && capOk("start"), "Restart needs both stop and start."));
  }
  if (r.registration.kind === "paused" && running) out.push(on("restore", "Restore to Herdr", capOk("register"), caps.register?.reason));
  if (!registered && r.registration.kind !== "conflict" && r.registration.kind !== "paused") {
    out.push(on("register", "Add to Herdr", capOk("register"), caps.register?.reason ?? "Herdr Core can't add machines."));
  }
  if (connected) {
    out.push(on("agent", r.agentKey ? "Open agent" : "Open agent", !!r.agentKey && running, r.agentKey ? "Start the sandbox first." : "No agent is configured for this sandbox."));
    if (r.resumable) out.push(on("resume", "Resume", running, "Start the sandbox first."));
    out.push(on("shell", "Open shell", running, "Start the sandbox first."));
    out.push(on("new-agent", "New agent session", !!r.agentKey && running, "No agent is configured for this sandbox."));
  }
  // Docker's own launcher, on this computer: works without Herdr registration (a workaround when an agent can't sign in through Herdr).
  if (running && r.agentKey) out.push(on("docker-agent", "Open with sbx run", capOk("list"), caps.list?.reason));
  if (registered && (r.warnings.length || r.connection !== "connected")) out.push(on("repair", "Repair", capOk("register"), caps.register?.reason));
  if (registered || r.registration.kind === "paused") out.push(on("unregister", "Remove from Herdr", capOk("unregister"), caps.unregister?.reason));
  // 0.3.0: management actions, after the everyday ones (they open a preview first).
  out.push(on("duplicate", "Duplicate…", capOk("create"), caps.create?.reason ?? "sbx create isn't available."));
  if (r.lifecycle !== "starting" && r.lifecycle !== "stopping") out.push(on("delete", "Delete…", capOk("remove"), caps.remove?.reason ?? "sbx rm isn't available."));
  return out;
}
