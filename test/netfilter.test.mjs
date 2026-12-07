// Ignore list, rule search and activity history.
import assert from "node:assert/strict";
import test from "node:test";
import {
  activityTarget, approvalCounts, approvalTarget, checkIgnoreHost, clearHistory, describeIgnore, filterRules, hostCovers, ignoreChoices, ignoreMatches,
  ignorePreview, makeIgnore, normalizeIgnore, resourceMatch, restoreHistory, splitApprovals, undoClear,
} from "../mods/docker-sbx/lib/netfilter.js";
import { mergeActivity, parseLog, parsePolicy, parseApprovals, ruleSource } from "../mods/docker-sbx/lib/policy.js";

// Captured live (sbx 0.55, Linux, disposable hds-test-v4).
const APPROVALS = parseApprovals(JSON.stringify([
  { created_at: "2026-12-07T01:59:49Z", detail: "Protocol: TCP\nResource type: domain\nno matching allow rule (default deny)", id: "network:ASRFeAfEXtgpLVNeYr1Z5CrOG2fx4P1_iIPZ5o2CXR8", options: [{ id: "allow", label: "Allow" }, { id: "dismiss", label: "Dismiss" }], sandbox_name: "hds-test-v4", title: "http-intake.logs.us5.datadoghq.com:443" },
  { created_at: "2026-12-07T01:59:50Z", detail: "Protocol: TCP\nResource type: domain\nno matching allow rule (default deny)", id: "network:VxbEoMaV1Mr6TDSq9LLryOlUgPTY1dbPnc9dsFoHcPs", options: [{ id: "allow", label: "Allow" }, { id: "dismiss", label: "Dismiss" }], sandbox_name: "hds-test-v4", title: "hds-approval-test.example.net:443" },
]));

test("approval → destination (host, port, protocol, sandbox)", () => {
  assert.deepEqual(approvalTarget(APPROVALS[0]), { host: "http-intake.logs.us5.datadoghq.com", port: 443, protocol: "tcp", sandbox: "hds-test-v4" });
});

test("example: always ignore the Datadog intake, exact, every sandbox", () => {
  const e = makeIgnore({ host: "http-intake.logs.us5.datadoghq.com", port: 443, protocol: "tcp" });
  const s = splitApprovals(APPROVALS, [e]);
  assert.deepEqual(s.visible.map(a => a.title), ["hds-approval-test.example.net:443"]);
  assert.equal(s.ignored.length, 1);
  assert.deepEqual(approvalCounts(APPROVALS, [e]), { pending: 1, ignored: 1, total: 2 });
});

test("patterns use sbx's semantics", () => {
  assert.equal(hostCovers("**.datadoghq.com", "datadoghq.com"), true);
  assert.equal(hostCovers("**.datadoghq.com", "a.b.datadoghq.com"), true);
  assert.equal(hostCovers("*.datadoghq.com", "datadoghq.com"), false);
  assert.equal(hostCovers("*.datadoghq.com", "logs.datadoghq.com"), true);
  assert.equal(hostCovers("*.datadoghq.com", "a.logs.datadoghq.com"), false);
  assert.equal(hostCovers("datadoghq.com", "evil-datadoghq.com"), false);
  assert.equal(hostCovers("**.datadoghq.com", "datadoghq.com.evil.net"), false);
});

test("broad or unsafe patterns are refused", () => {
  for (const bad of ["*", "**", "*.com", "**.co.uk", "a.*.com", "ex ample.com", "", "**.", "-x.com"]) assert.equal(checkIgnoreHost(bad).ok, false, bad);
  assert.equal(checkIgnoreHost("**.datadoghq.com").broad, "datadoghq.com and every subdomain");
  assert.equal(checkIgnoreHost("10.0.0.1").ok, true);
  assert.equal(checkIgnoreHost("[2001:db8::1]").host, "2001:db8::1");
});

test("port, protocol and sandbox narrow an entry; unknown protocol matches only 'any'", () => {
  const t = { host: "x.example.org", port: 443, protocol: "tcp", sandbox: "a" };
  assert.equal(ignoreMatches(makeIgnore({ host: "x.example.org", port: 80 }), t), false);
  assert.equal(ignoreMatches(makeIgnore({ host: "x.example.org", protocol: "udp" }), t), false);
  assert.equal(ignoreMatches(makeIgnore({ host: "x.example.org", sandbox: "b" }), t), false);
  assert.equal(ignoreMatches(makeIgnore({ host: "x.example.org", sandbox: "a", port: 443, protocol: "tcp" }), t), true);
  assert.equal(ignoreMatches(makeIgnore({ host: "x.example.org", protocol: "tcp" }), { ...t, protocol: null }), false);
});

test("choices go from narrow to broad; the broad one is a registrable domain", () => {
  const c = ignoreChoices(APPROVALS[0]);
  assert.deepEqual(c.map(x => x.entry.host), ["http-intake.logs.us5.datadoghq.com", "http-intake.logs.us5.datadoghq.com", "**.datadoghq.com"]);
  assert.equal(c[0].entry.sandbox, "hds-test-v4");
  assert.equal(c[1].entry.sandbox, null);
  const uk = ignoreChoices({ title: "a.b.example.co.uk:443", detail: "Protocol: TCP", sandbox: null });
  assert.equal(uk.at(-1).entry.host, "**.example.co.uk");
});

test("preview before adding: what it hides now, in approvals and in activity", () => {
  const log = parseLog(JSON.stringify({ blocked: [{ sandbox_id: "hds-test-v4", host: "http-intake.logs.us5.datadoghq.com:443", proxy_type: "forward", count: 1, last_seen: "2026-12-07T01:59:49Z" }], allowed: [{ sandbox_id: "hds-test-v4", host: "chatgpt.com:443", proxy_type: "forward-bypass", count: 1 }] }));
  const p = ignorePreview(makeIgnore({ host: "**.datadoghq.com" }), { approvals: APPROVALS, activity: log.entries });
  assert.deepEqual(p, { approvals: 1, activityHosts: ["http-intake.logs.us5.datadoghq.com:443"] });
  assert.equal(activityTarget(log.entries[1]).port, 443);
});

test("storage: survives a round trip; malformed and duplicate entries dropped; edit keeps the id", () => {
  const a = makeIgnore({ host: "x.example.org", port: 443 }, 5);
  const stored = JSON.parse(JSON.stringify([a, { ...a, id: "other" }, { host: "*" }, null, "x", { host: "y.example.org", port: 99999 }]));
  const back = normalizeIgnore(stored);
  assert.deepEqual(back, [a]);
  const edited = makeIgnore({ ...a, port: null }, a.createdAt, a.id);
  assert.equal(edited.id, a.id);
  assert.match(describeIgnore(edited), /any port · any protocol · every sandbox/);
});

test("removing an entry makes Docker's still-pending request visible again", () => {
  const e = makeIgnore({ host: "**.datadoghq.com" });
  assert.equal(splitApprovals(APPROVALS, [e]).visible.length, 1);
  assert.equal(splitApprovals(APPROVALS, []).visible.length, 2);
});

// ---- rule search / activity history -----------------------------------------------------
const RULES = parsePolicy(JSON.stringify({ rules: [
  { id: "r1", decision: "allow", scope: "global", applies_to: "all", resources: ["api.openai.com:443", "**.github.com"], actions: ["net:connect:tcp"], provenance: { created_via: "default" } },
  { id: "r2", decision: "deny", scope: "sandbox:s1", applies_to: "sandbox:s1", sandbox_id: "s1", resources: ["10.0.0.0/8:5432"], actions: ["net:connect:tcp", "net:connect:udp"] },
  { id: "r3", decision: "allow", scope: "sandbox:s2", applies_to: "sandbox:s2", sandbox_id: "s2", resources: ["*.example.com"], actions: ["net:connect:tcp"], provenance: { created_via: "approval" } },
  { id: "default-deny-all", decision: "deny", scope: "global", resources: ["**"], reason: "implicit fallback" },
] })).rules;
const ids = r => r.map(x => x.rule.id);

test("search by host text, by pattern, by IP in a CIDR; port narrows", () => {
  assert.deepEqual(ids(filterRules(RULES, { query: "openai" })), ["r1"]);
  assert.deepEqual(ids(filterRules(RULES, { query: "codeload.github.com" })), ["r1"]);
  assert.equal([...filterRules(RULES, { query: "codeload.github.com" })[0].how][0], "pattern");
  assert.deepEqual(ids(filterRules(RULES, { query: "10.1.2.3:5432" })), ["r2"]);
  assert.deepEqual(ids(filterRules(RULES, { query: "10.1.2.3:22" })), []);
  assert.deepEqual(ids(filterRules(RULES, { query: "a.example.com" })), ["r3"]);
  assert.deepEqual(ids(filterRules(RULES, { query: "example.com" })), ["r3"], "text match on the stored pattern");
  assert.deepEqual(ids(filterRules(RULES, { query: "api.openai.com", port: 80 })), []);
});

test("filters: decision, scope, sandbox, protocol, source; counts and clear", () => {
  assert.deepEqual(ids(filterRules(RULES, { decision: "deny" })), ["r2", "default-deny-all"]);
  assert.deepEqual(ids(filterRules(RULES, { scope: "sandbox" })), ["r2", "r3"]);
  assert.deepEqual(ids(filterRules(RULES, { sandbox: "s1" })), ["r1", "r2", "default-deny-all"], "global rules apply to s1 too");
  assert.deepEqual(ids(filterRules(RULES, { protocol: "udp" })), ["r2", "default-deny-all"]);
  assert.deepEqual(ids(filterRules(RULES, { source: "an approval" }, ruleSource)), ["r3"]);
  assert.equal(filterRules(RULES, {}).length, RULES.length, "no filters: every rule");
  assert.equal(resourceMatch("**.github.com", ""), "text");
});

// ---- rule search / activity history -----------------------------------------------------
test("clear, undo, new activity after clearing, restore", () => {
  const snap = (t, c = 1) => ({ entries: [{ key: "blocked|s|a:443||", host: "a:443", result: "blocked", count: c, lastSeen: t }, { key: "allowed|s|b:443||", host: "b:443", result: "allowed", count: 1, lastSeen: "2026-12-07T01:00:00Z" }] });
  const n = { entries: mergeActivity([], snap("2026-12-07T01:00:00Z")), clearedAt: 0 };
  assert.equal(n.entries.length, 2);
  clearHistory(n, Date.parse("2026-12-07T02:00:00Z"));
  assert.equal(n.entries.length, 0);
  n.entries = mergeActivity(n.entries, snap("2026-12-07T01:00:00Z"), { clearedAt: n.clearedAt });
  assert.equal(n.entries.length, 0, "old events stay hidden after a refresh");
  n.entries = mergeActivity(n.entries, snap("2026-12-07T02:05:00Z", 2), { clearedAt: n.clearedAt });
  assert.deepEqual(n.entries.map(e => e.host), ["a:443"], "new activity appears after clearing");
  assert.equal(undoClear(n), true);
  assert.deepEqual(n.entries.map(e => e.host).sort(), ["a:443", "b:443"]);
  assert.equal(n.entries.find(e => e.host === "a:443").count, 2, "the newer data wins");
  assert.equal(undoClear(n), false, "only one undo");
  clearHistory(n, 1); clearHistory(n, 2);
  undoClear(n);
  assert.equal(n.clearedAt, 1, "repeated clearing: undo returns to the previous clear");
  restoreHistory(n);
  assert.equal(n.clearedAt, 0);
  n.entries = mergeActivity(n.entries, snap("2026-12-07T01:00:00Z"), { clearedAt: n.clearedAt });
  assert.equal(n.entries.length, 2, "restore shows what Docker's log still holds");
});

test("kit rules (created_via provisioned, captured live) are labelled as a kit, not 'added locally'", () => {
  const [r] = parsePolicy(JSON.stringify({ rules: [{ id: "8ee795d8", decision: "allow", scope: "sandbox:hds-test-v4", sandbox_id: "hds-test-v4", resources: ["codeload.github.com:443"], actions: ["net:connect:tcp"], provenance: { created_via: "provisioned", source: "sandboxes" } }] })).rules;
  assert.equal(ruleSource(r), "a kit");
  assert.deepEqual(ids(filterRules([r], { source: "a kit" }, ruleSource)), ["8ee795d8"]);
});
