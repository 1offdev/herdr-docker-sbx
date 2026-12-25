// The network approval popup: where it goes, which agent it can write to and what it writes.
// Pure: no "herdr" import. Drawn by views/popup.js.
//
// Herdr's own notification has one action (a click), so requests that need an answer get a small
// window of this mod instead (openOverlay kind "window": no dimming, no keyboard focus, stays open).
//
// Writing to an agent uses `hc send` (paste, then Enter). Checked with hc 0.1.23:
// - `--if idle|working` types only in exactly that state. A program that reports no state, such as
//   the shell left behind when an agent exits, is refused, so the text never lands in a shell.
// - An agent that reports "done" or "error" can't be named with --if; plain send works for it.
// - A "blocked" agent has a question of its own open: typing would answer that, so it's refused.
// The text comes from fixed sentences plus a destination checked character by character, and has no
// characters a shell would act on.

import { machineForSandbox } from "./hc.js";
import { approvalTarget } from "./netfilter.js";

// below: Herdr's own notifications (72 px high, 16 px from the corner) fit under the popup: one that
// appears never covers its buttons, and "agent finished" shows up right there after a question.
export const POPUP = Object.freeze({ width: 430, height: 256, margin: 16, below: 80 });
export const SEND_TIMEOUT = 100_000; // hc holds a message for up to 60 s while the person types there

/**
 * Top-left corner for the bottom right of the window. win: its size as on_size_change reports it.
 * Desktop scales an overlay's width and height by its zoom, but not `at` (verified with 0.1.21).
 */
export function popupAt(win, zoom = 1, size = POPUP) {
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const at = (total, len) => Math.max(0, Math.round((Number(total) || 0) - len * z - size.margin));
  return { x: at(win?.width, size.width), y: at(win?.height, size.height + size.below) };
}

/** Which approval to show: the one on screen while it waits, else the asked-for one, else the first. */
export function currentApproval(list, id, first = null) {
  const at = i => (list ?? []).find(a => a.id === i);
  return at(id) ?? at(first) ?? list?.[0] ?? null;
}

/** The approval `step` places from this one, around the end. */
export function neighbour(list, id, step) {
  const n = list?.length ?? 0;
  if (!n) return null;
  const i = Math.max(0, list.findIndex(a => a.id === id));
  return list[(((i + step) % n) + n) % n];
}

const RANK = { working: 0, blocked: 1, done: 2, idle: 3 };

/**
 * Agents in a sandbox that Herdr can write to: herdr agents() (terminals that report a state) on the
 * machine registered for it. The likeliest asker first: working, then the latest to change.
 */
export function sandboxAgents(agents, machines, sandbox) {
  const hit = sandbox ? machineForSandbox(machines ?? [], sandbox) : null;
  if (!hit || hit.match === "name-other-target") return [];
  const prefix = `${hit.machine.name}/`;
  return (agents ?? []).filter(a => typeof a?.address === "string" && a.address.startsWith(prefix) && !a.program?.shell)
    .map(a => ({ address: a.address, name: a.program?.name || a.app || "Agent", status: a.status ?? null, tab: a.tab_name ?? null, seq: a.seq ?? 0 }))
    .sort((a, b) => (RANK[a.status] ?? 9) - (RANK[b.status] ?? 9) || b.seq - a.seq);
}

/** How to send in the state `hc get` reports: { flag } (null: no --if for it) or { refuse }. */
export function sendPlan(state, name = "The agent") {
  if (state === "idle" || state === "working") return { flag: state };
  if (state === "done" || state === "error") return { flag: null };
  if (state === "blocked") return { refuse: `${name} is waiting for your answer in its own terminal. Answer that first.` };
  return { refuse: `${name} isn't running in that terminal any more.` };
}

/** The host as it goes into text and URLs, or null for anything that isn't a plain host name or address. */
function plainHost(host) {
  if (!host || host.length > 253 || !/^[a-z0-9][a-z0-9.-]*$|^[0-9a-f:.]*:[0-9a-f:.]*$/.test(host)) return null;
  return host.includes(":") ? `[${host}]` : host;
}

const HTTP_PORTS = new Set([80, 3000, 5173, 8000, 8080, 8888]);

/**
 * The destination as a page to look at in the person's browser, or null when it can't be one: UDP, or
 * a port below 1024 other than 80 and 443 (browsers refuse most of those). An approval has no path or
 * scheme, so it is the site's front page, https unless the port is a usual http one.
 */
export function siteUrl(a) {
  const { host, port, protocol } = approvalTarget(a);
  const h = plainHost(host);
  if (!h || protocol === "udp" || (port && port < 1024 && port !== 80 && port !== 443) || port > 65535) return null;
  const scheme = HTTP_PORTS.has(port) ? "http" : "https";
  return `${scheme}://${h}${port && port !== 80 && port !== 443 ? `:${port}` : ""}/`;
}

/** "api.example.com:443 over TCP", or null for anything that isn't a plain host. */
function destination(a) {
  const { host, port, protocol } = approvalTarget(a);
  const h = plainHost(host);
  if (!h) return null;
  return `${h}${port ? `:${port}` : ""}${protocol ? ` over ${protocol.toUpperCase()}` : ""}`;
}

export function askMessage(a) {
  return `[Docker Sandboxes] A request from this sandbox to ${destination(a) ?? "a new destination"} is blocked and waiting for my approval. What is it for, and do you need it? Please answer here first, and do not look for a way around the block. If you did not start it, say so.`;
}

export function allowedMessage(a) {
  return `[Docker Sandboxes] I allowed ${destination(a) ?? "the destination that was waiting"} for this sandbox. The blocked request was not replayed, so try it again if you still need it.`;
}
