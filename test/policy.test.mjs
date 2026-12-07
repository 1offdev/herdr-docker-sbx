// Network rules, activity and approvals.
// Rule semantics asserted here were verified live with `sbx policy check` on Linux
//; the JSON shapes are captures in test/fixtures/sbx-0.55-json.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  buildRule, checkArgv, checkResource, filterActivity, mergeActivity, optionMeaning, parseApprovals, parseCheck, parseLog, parsePolicy,
  removeRuleArgv, respondArgv, rulePreview, ruleScopeText, ruleSource, splitHostPort,
} from "../mods/docker-sbx/lib/policy.js";

const fx = f => readFileSync(new URL(`./fixtures/sbx-0.55-json/${f}`, import.meta.url), "utf8");

test("policy ls (captured): network rules, protocols, provenance, the implicit fallback", () => {
  const { rules } = parsePolicy(fx("policy-ls-with-test-rules.json"));
  assert.equal(rules.length, 15);
  const net = rules.filter(r => r.network);
  assert.equal(net.length, 13, "filesystem rules are kept apart");
  const fallback = rules.find(r => r.id === "default-deny-all");
  assert.equal(fallback.fallback, true);
  assert.equal(fallback.editable, false);
  assert.equal(ruleSource(fallback), "sbx (fallback)");
  assert.deepEqual(fallback.protocols, ["tcp", "udp"]);
  const udp = rules.find(r => r.resources[0] === "hds-test-udp.invalid");
  assert.deepEqual([udp.decision, udp.protocols, udp.createdVia, udp.fallback], ["deny", ["udp"], "added", false]);
  assert.equal(ruleSource(rules.find(r => r.id === "default-ai-services")), "sbx defaults");
  assert.equal(ruleScopeText(udp), "All sandboxes, existing and future");
  assert.equal(ruleScopeText({ scope: "sandbox", sandbox: "box" }), "Only box");
});

test("resources: the forms sbx accepts, refusing what it refuses (verified live)", () => {
  const ok = r => checkResource(r).ok;
  for (const r of ["example.com", "api.example.com:443", "*.example.com", "**.example.com", "**", "10.0.0.0/8", "10.1.2.3", "10.1.2.3:5432", "[2001:db8::1]:443", "2001:db8::/32", "x-[12].example.com"]) assert.ok(ok(r), r);
  for (const r of ["*", "2001:db8::1", "a b", "a,b", "host:70000", "10.0.0.0/33", "*:443", "-x", "$(id)", "a;b", "\"q\""]) assert.ok(!ok(r), r);
  assert.match(checkResource("*").text, /use "\*\*"/);
  assert.match(checkResource("2001:db8::1").text, /Bracket/);
  // Wildcard semantics as sbx applies them.
  assert.match(checkResource("*.example.com").text, /one subdomain level of example\.com \(not example\.com itself\)/);
  assert.match(checkResource("**.example.com").text, /example\.com and every subdomain/);
  // Breadth.
  assert.equal(checkResource("**").broad, "all");
  assert.equal(checkResource("0.0.0.0/0").broad, "all");
  assert.equal(checkResource("**.com").broad, "tld");
  assert.equal(checkResource("*.co.uk").broad, "tld");
  assert.equal(checkResource("10.0.0.0/8").broad, "cidr");
  assert.equal(checkResource("**.github.com").broad, undefined);
});

test("new rules: argv, scope, protocol, preview; broad allows need a deliberate confirmation", () => {
  const b = buildRule({ decision: "allow", resources: "api.example.com:443, *.example.org", sandbox: "box", protocols: ["tcp"] });
  assert.deepEqual(b.errors, []);
  assert.deepEqual(b.argv, ["--no-input", "policy", "allow", "network", "--sandbox", "box", "--protocol", "tcp", "api.example.com:443,*.example.org"]);
  assert.deepEqual(b.warnings, []);
  const p = rulePreview(b).join("\n");
  assert.match(p, /Allow api\.example\.com:443 on port 443/);
  assert.match(p, /Allow \*\.example\.org \(one subdomain level of example\.org \(not example\.org itself\)\) on every port/);
  assert.match(p, /Applies to only box; TCP\./);
  assert.match(p, /A block rule in any scope still wins/);
  const g = buildRule({ decision: "allow", resources: "**" });
  assert.ok(g.warnings.some(w => w.confirm && w.broad === "all"));
  assert.ok(g.warnings.some(w => /every sandbox, existing and future/.test(w.text)));
  const d = buildRule({ decision: "deny", resources: "**" });
  assert.ok(!d.warnings.some(w => w.broad), "blocking broadly narrows access: no breadth warning");
  assert.match(rulePreview(d).join(" "), /TCP and UDP/);
  assert.deepEqual(buildRule({ decision: "allow", resources: "" }).errors, ["Enter at least one host, pattern, IP or CIDR."]);
  assert.ok(buildRule({ decision: "allow", resources: "x.example", sandbox: "nope" }, { validSandbox: () => false }).errors.includes("Not a sandbox name."));
  assert.equal(buildRule({ decision: "maybe", resources: "x.example" }).argv, undefined);
  assert.ok(buildRule({ decision: "allow", resources: "x.example", protocols: ["udp"] }).warnings.some(w => /experimental/.test(w.text)));
});

test("rule removal and checks: structured argv with validated ids and targets", () => {
  assert.deepEqual(removeRuleArgv({ id: "a65d04a5-2721", scope: "global" }), ["--no-input", "policy", "rm", "network", "--id", "a65d04a5-2721", "--force"]);
  assert.deepEqual(removeRuleArgv({ id: "r1", scope: "sandbox", sandbox: "box" }), ["--no-input", "policy", "rm", "network", "--sandbox", "box", "--id", "r1", "--force"]);
  assert.throws(() => removeRuleArgv({ id: "--all" }));
  assert.throws(() => removeRuleArgv({ id: "a b" }));
  assert.deepEqual(checkArgv("https://api.example.com/x", "box"), ["--no-input", "policy", "check", "network", "--sandbox", "box", "--json", "https://api.example.com/x"]);
  assert.throws(() => checkArgv("-v"));
  assert.throws(() => checkArgv("a b"));
  const c = parseCheck(fx("policy-check-allowed.json"));
  assert.deepEqual([c.allowed, c.target, c.context, c.governance], [true, "hds-test-allow.invalid:443", "global", false]);
  assert.equal(parseCheck("{}").allowed, false, "anything but an explicit true is not allowed");
});

const LOG = {
  updated_at: "2026-12-05T10:00:00Z",
  allowed: [{ sandbox_id: "id-a", host: "api.example.com:443", proxy_type: "forward", rule: "r1", reason: "", count: 3, first_seen: "2026-12-05T09:00:00Z", last_seen: "2026-12-05T09:59:00Z" }],
  blocked: [{ sandbox_id: "id-b", host: "evil.example:443", proxy_type: "transparent", rule: "default-deny-all", reason: "no rule", count: 1, first_seen: "2026-12-05T09:30:00Z", last_seen: "2026-12-05T09:30:00Z" }],
};

test("activity: Docker's aggregated log; merged, not duplicated; bounded; clearing hides only", () => {
  // The documented shape (sbx policy log --help and docs); the only capture is the empty log.
  assert.deepEqual(parseLog(fx("policy-log-empty.json")).entries, []);
  const names = new Map([["id-a", "alpha"]]);
  const s1 = parseLog(JSON.stringify(LOG), names);
  assert.deepEqual(s1.entries.map(e => `${e.result} ${e.sandbox} ${e.host} ${e.count}`), ["allowed alpha api.example.com:443 3", "blocked id-b evil.example:443 1"]);
  let shown = mergeActivity([], s1);
  const again = JSON.parse(JSON.stringify(LOG));
  again.allowed[0].count = 5; again.allowed[0].last_seen = "2026-12-05T10:05:00Z";
  shown = mergeActivity(shown, parseLog(JSON.stringify(again), names));
  assert.equal(shown.length, 2, "an aggregate is updated, never duplicated");
  assert.deepEqual([shown[0].host, shown[0].count, shown[0].delta], ["api.example.com:443", 5, 2]);
  const many = { entries: Array.from({ length: 50 }, (_, i) => ({ key: `k${i}`, host: `h${i}`, result: "allowed", count: 1, lastSeen: new Date(1e12 + i * 1000).toISOString() })) };
  const bounded = mergeActivity([], many, { limit: 10 });
  assert.equal(bounded.length, 10);
  assert.equal(bounded[0].host, "h49", "newest first; the oldest go");
  assert.equal(mergeActivity([], parseLog(JSON.stringify(again), names), { clearedAt: Date.parse("2026-12-05T10:00:00Z") }).length, 1, "only entries seen after clearing come back");
  assert.deepEqual(filterActivity(shown, { result: "blocked" }).map(e => e.host), ["evil.example:443"]);
  assert.deepEqual(filterActivity(shown, { sandbox: "alpha" }).map(e => e.host), ["api.example.com:443"]);
  assert.deepEqual(filterActivity(shown, { query: "DEFAULT-deny" }).map(e => e.host), ["evil.example:443"]);
  assert.deepEqual(splitHostPort("[2001:db8::1]:443"), { host: "[2001:db8::1]", port: 443 });
});

test("activity (captured live, sbx 0.55): sandbox names, reasons and the rule each entry names", () => {
  const { entries, updatedAt } = parseLog(fx("policy-log-live.json"));
  assert.equal(updatedAt, null, "0.55 has no updated_at");
  assert.deepEqual(entries.map(e => [e.result, e.sandbox, e.host, e.rule, e.reason]), [
    ["allowed", "hds-test-a", "github.com:443", null, null],
    ["blocked", "hds-test-a", "x.hds-blocked.invalid:443", "ff02c86c-88f9-4278-b35c-da1a9d40dc7a", "Denied by local rule"],
    ["blocked", "hds-test-a", "example.com:443", "default-deny-all", "No matching allow rule (default deny)"],
  ]);
});

test("sandbox rules (captured live): scope sandbox:<name>, removal scoped to it", () => {
  const r = parsePolicy(fx("policy-ls-sandbox-rule.json")).rules.find(x => x.scope === "sandbox");
  assert.deepEqual([r.sandbox, r.appliesTo, r.decision, r.resources, r.protocols], ["hds-test-a", "hds-test-a", "deny", ["**.hds-blocked.invalid"], ["tcp", "udp"]]);
  assert.equal(ruleScopeText(r), "Only hds-test-a");
  assert.deepEqual(removeRuleArgv(r).slice(4, 8), ["--sandbox", "hds-test-a", "--id", r.id]);
});

test("approvals: only Docker's options, validated, honest about what they do", () => {
  assert.deepEqual(parseApprovals(fx("approval-ls-empty.json")), []);
  // The JSON shape of a pending approval wasn't observable (no sandbox could run); the parser reads
  // the table's columns under the likely names and drops what it doesn't understand.
  const a = parseApprovals(JSON.stringify([
    { id: "net:abc123", sandbox: "box", title: "api.new.example:443", detail: "codex wants to connect", options: [{ id: "allow", label: "Allow" }, { id: "dismiss", label: "Dismiss" }, { id: "x y", label: "bad" }] },
    { id: "--evil", options: ["allow"] },
  ]));
  assert.equal(a.length, 1);
  assert.deepEqual(a[0].options.map(o => o.id), ["allow", "dismiss"]);
  assert.deepEqual(respondArgv(a[0], "allow"), ["--no-input", "policy", "approval", "respond", "net:abc123", "--option", "allow"]);
  assert.throws(() => respondArgv(a[0], "allow-all"), /not an option/);
  assert.match(optionMeaning("allow", a[0]), /this host and port only\) for box\. The blocked request isn't replayed/);
  assert.match(optionMeaning("dismiss", a[0]), /Keeps it blocked/);
  assert.deepEqual(parseApprovals('{"approvals":[{"approval_id":"p1","options":["dismiss"]}]}').map(x => x.id), ["p1"]);
});

test("check (captured live): the fallback is implicit with no rule; a block rule is named without its layer", () => {
  const imp = parseCheck(fx("policy-check-denied-implicit.json"));
  assert.deepEqual([imp.allowed, imp.denyKind, imp.rule, imp.reason], [false, "implicit", null, "No matching allow rule (default deny)"]);
  const byRule = parseCheck(fx("policy-check-denied-rule.json"));
  assert.equal(byRule.allowed, false);
  assert.match(byRule.rule, /^[0-9a-f-]{36}$/);
});
