// Bulk operations on selected sandboxes. Pure: the runner gets the per-sandbox operation
// from the caller (lifecycle.js through the panel), so Node tests drive it with fakes.
//
// - State-aware: a sandbox already in the wanted state is skipped, with the reason.
// - Serial: one sandbox at a time. Concurrent boots can exceed sbx's start deadline (seen on this
//   test machine), and one at a time keeps the Docker daemon and the host responsive.
// - One confirmation for the whole batch: the operations then run with skipConfirm.
// - Results by name, with the state before and after; failures stay selected for a retry.

export const BULK_ACTIONS = {
  start: { label: "Start", verb: "Starting", past: "started" },
  stop: { label: "Stop", verb: "Stopping", past: "stopped" },
  restart: { label: "Restart", verb: "Restarting", past: "restarted" },
  register: { label: "Add to Herdr", verb: "Adding to Herdr", past: "added to Herdr" },
  unregister: { label: "Remove from Herdr", verb: "Removing from Herdr", past: "removed from Herdr" },
  delete: { label: "Delete", verb: "Deleting", past: "deleted" },
};

const running = r => r.lifecycle === "running" || r.lifecycle === "unresponsive";
const busy = r => r.lifecycle === "starting" || r.lifecycle === "stopping";
const inHerdr = r => !!r.registration?.machine && r.registration.kind !== "paused" && r.registration.kind !== "conflict";

/** Why a sandbox is skipped for an action, or null when it should run. */
export function skipReason(action, r) {
  if (!r) return "it no longer exists";
  if (busy(r) && action !== "delete") return `it is ${r.lifecycle}`;
  switch (action) {
    case "start": return running(r) ? "already running" : null;
    case "stop": return r.lifecycle === "stopped" ? "already stopped" : null;
    case "restart": return running(r) ? null : "not running (use Start)";
    case "register": return r.connection === "connected" ? "already connected in Herdr" : r.registration?.kind === "conflict" ? "its name is used by another Herdr machine" : null;
    case "unregister": return inHerdr(r) || r.registration?.kind === "paused" ? null : "not in Herdr";
    case "delete": return null;
    default: return "unknown action";
  }
}

/** → { run: [row], skip: [{name, reason}] } in the given (display) order. */
export function planBulk(action, names, rows) {
  const byName = new Map(rows.map(r => [r.name, r]));
  const run = [], skip = [];
  for (const n of names) {
    const r = byName.get(n);
    const why = skipReason(action, r);
    if (why) skip.push({ name: n, reason: why });
    else run.push(r);
  }
  return { run, skip };
}

/** The one confirmation for a batch: { title, detail, confirmLabel, danger } or null (nothing to ask). */
export function bulkConfirm(action, plan) {
  const n = plan.run.length;
  if (!n) return null;
  const a = BULK_ACTIONS[action];
  const names = plan.run.map(r => r.name);
  const list = names.length > 12 ? `${names.slice(0, 12).join(", ")} and ${names.length - 12} more` : names.join(", ");
  const working = plan.run.filter(r => r.sessions?.working || r.sessions?.blocked);
  const lines = [`${a.label}: ${list}.`];
  if (plan.skip.length) lines.push(`Skipped: ${plan.skip.map(s => `${s.name} (${s.reason})`).join(", ")}.`);
  if (working.length && ["stop", "restart", "delete", "unregister"].includes(action)) {
    lines.push(`Agents are working or waiting in ${working.map(r => r.name).join(", ")}.${action === "unregister" ? " They keep running in the sandbox." : " Their programs end."}`);
  }
  if (action === "stop" || action === "restart") lines.push("Sandboxes in Herdr are removed from Herdr while stopped and added back when they start from this panel, so Herdr doesn't start them again.");
  if (action === "delete") lines.push("Each sandbox and everything inside it is deleted: installed tools, agent conversation histories and sign-in state stored there. Workspace folders on this computer are kept. This can't be undone.");
  if (action === "unregister") lines.push("Herdr forgets these machines. The sandboxes, their workspaces and agent histories aren't changed.");
  lines.push("They run one at a time; each result is shown by name.");
  const dangerous = action === "delete" || (["stop", "restart"].includes(action) && working.length > 0);
  return {
    title: `${a.label} ${n} sandbox${n > 1 ? "es" : ""}?`,
    detail: lines.join("\n\n"),
    confirmLabel: action === "delete" ? `Delete ${n} sandbox${n > 1 ? "es" : ""}` : working.length && dangerous ? `${a.label} anyway` : a.label,
    danger: dangerous,
  };
}

/**
 * Runs the batch one sandbox at a time.
 * op(action, row) → Promise<{ok, level, text, cancelled?}> (the lifecycle call, skipConfirm set)
 * stateOf(name) → Promise<string|null> (the sandbox's state from a fresh sbx ls, null if gone)
 * onProgress({name, index, total}) for the panel.
 * → { results: [{name, outcome: "done"|"skipped"|"failed", text, before, after}], failed: [name] }
 */
export async function runBulk(action, plan, { op, stateOf, onProgress = () => {}, cancelled = () => false }) {
  const results = plan.skip.map(s => ({ name: s.name, outcome: "skipped", text: `Skipped: ${s.reason}.`, before: null, after: null }));
  let i = 0;
  for (const row of plan.run) {
    i++;
    if (cancelled()) { results.push({ name: row.name, outcome: "skipped", text: "Not started: the batch was cancelled.", before: row.lifecycle, after: row.lifecycle }); continue; }
    onProgress({ name: row.name, index: i, total: plan.run.length });
    let r;
    try { r = await op(action, row); }
    catch (e) { r = { ok: false, level: "error", text: `Unexpected error: ${String(e?.message ?? e).slice(0, 200)}` }; }
    let after = null;
    try { after = await stateOf(row.name); } catch { after = "unknown"; }
    const outcome = r?.ok ? "done" : r?.cancelled ? "skipped" : "failed";
    results.push({ name: row.name, outcome, text: r?.text ?? "", before: row.lifecycle, after: after ?? "deleted" });
  }
  const order = new Map(plan.run.concat(plan.skip.map(s => ({ name: s.name }))).map((r, k) => [r.name, k]));
  results.sort((a, b) => (order.get(a.name) ?? 0) - (order.get(b.name) ?? 0));
  return { results, failed: results.filter(r => r.outcome === "failed").map(r => r.name) };
}

/** One line for the panel: "2 started, 1 skipped, 1 failed". */
export function bulkSummary(action, results) {
  const c = { done: 0, skipped: 0, failed: 0 };
  for (const r of results) c[r.outcome]++;
  return [c.done && `${c.done} ${BULK_ACTIONS[action].past}`, c.skipped && `${c.skipped} skipped`, c.failed && `${c.failed} failed`].filter(Boolean).join(", ") || "nothing to do";
}
