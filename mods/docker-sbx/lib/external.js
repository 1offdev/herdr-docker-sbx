// External lifecycle changes: another program started or stopped a sandbox.
// sbx has no supported event stream, so the view compares successive
// `sbx ls` polls with what this mod itself requested (an earlier standalone app's
// external.rs). It reports what it observed, never which program did it, and
// never stops a sandbox again on its own. Pure.

export const REQUEST_WINDOW_MS = 120_000;     // a request explains a transition this long
export const RESTART_AFTER_STOP_MS = 15 * 60_000;

const bucket = s => (s === "running" || s === "starting" || s === "unresponsive" ? "running" : s === "missing" ? "missing" : s === "unknown" ? "unknown" : "stopped");

/** Record that the mod asked for `action` ("start" | "stop" | "create" | "rm"). Returns the new list (kept short). */
export function noteRequest(requests, sandbox, action, now) {
  return [...(requests ?? []).filter(r => now - r.at < RESTART_AFTER_STOP_MS * 2), { sandbox, action, at: now }];
}

/**
 * from/to: normalized states. requests: [{sandbox, action, at}].
 * stoppedByMod: epoch ms of the mod's last verified stop of this sandbox, or null.
 * Returns null (no change, or nothing to say) or {sandbox, from, to, requested, restartedAfterStop, message}.
 */
export function classifyTransition(sandbox, from, to, requests, stoppedByMod, now) {
  const f = bucket(from), t = bucket(to);
  if (f === t || f === "unknown" || t === "unknown") return null;
  const mine = (requests ?? []).filter(r => r.sandbox === sandbox);
  // A sandbox the panel created appears stopped (or running); one it deleted goes missing.
  const want = f === "missing" ? "create" : t === "missing" ? "rm" : t === "running" ? "start" : t === "stopped" ? "stop" : null;
  const requested = !!want && mine.some(r => r.action === want && now - r.at <= REQUEST_WINDOW_MS);
  const lastStart = Math.max(-Infinity, ...mine.filter(r => r.action === "start").map(r => r.at));
  const restartedAfterStop = !requested && t === "running" && f === "stopped" && stoppedByMod != null &&
    now - stoppedByMod <= RESTART_AFTER_STOP_MS && lastStart < stoppedByMod;
  let message;
  if (requested) message = `${sandbox} is now ${to}.`;
  else if (restartedAfterStop) {
    message = `${sandbox} was stopped successfully but started again outside this panel. A program that keeps a connection to the sandbox (for example an SSH client's reconnect or another desktop app) may have reconnected. It was not stopped again.`;
  } else if (t === "missing") message = `${sandbox} was removed outside this panel.`;
  else if (f === "missing") message = `${sandbox} was created outside this panel.`;
  else message = `${sandbox} is now ${to} (changed outside this panel).`;
  return { sandbox, from, to, requested, restartedAfterStop, message };
}

/**
 * Compare two polls. prev/next: Map(name → state). Returns the transitions to
 * report. The first poll (prev null) reports nothing.
 */
export function diffStates(prev, next, requests, stoppedByMod, now) {
  if (!prev) return [];
  const names = new Set([...prev.keys(), ...next.keys()]);
  const out = [];
  for (const n of names) {
    const c = classifyTransition(n, prev.get(n) ?? "missing", next.get(n) ?? "missing", requests, stoppedByMod?.[n] ?? null, now);
    if (c && !c.requested) out.push(c);
  }
  return out;
}
