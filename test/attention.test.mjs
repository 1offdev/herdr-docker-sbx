import { test } from "node:test";
import assert from "node:assert/strict";
import * as A from "../mods/docker-sbx/lib/attention.js";
import { splitApprovals } from "../mods/docker-sbx/lib/netfilter.js";
import { parseApprovals } from "../mods/docker-sbx/lib/policy.js";

const ap = (id, title = `${id}.example.com:443`, sandbox = "s1") => ({ id: `network:${id}`, title, sandbox, options: [] });

test("prefs file: missing, malformed and valid text", () => {
  assert.deepEqual(A.parseNetPrefs(null), { found: false, ignore: [], alerts: { chime: false, toast: false, tellAgent: true } });
  assert.equal(A.parseNetPrefs("{nope").found, false);
  assert.equal(A.parseNetPrefs("[]").found, false);
  const p = A.parseNetPrefs(JSON.stringify({ version: 1, ignore: "x", alerts: { chime: "yes", toast: true } }));
  assert.deepEqual(p, { found: true, ignore: [], alerts: { chime: false, toast: true, tellAgent: true } });
});

test("prefs file: round trip keeps the ignore list and alerts", () => {
  const ignore = [{ host: "telemetry.example.com", port: 443, sandbox: null, protocol: null, addedAt: 1 }];
  const text = A.formatNetPrefs({ ignore, alerts: { chime: true } });
  const back = A.parseNetPrefs(text);
  assert.equal(back.found, true);
  assert.deepEqual(back.alerts, { chime: true, toast: false, tellAgent: true });
  assert.equal(A.parseNetPrefs(A.formatNetPrefs({ alerts: { tellAgent: false } })).alerts.tellAgent, false, "turning it off is remembered");
  assert.equal(back.ignore.length, 1);
  assert.equal(back.ignore[0].host, "telemetry.example.com");
  assert.equal(A.formatNetPrefs(back), text, "stable: rewriting an unchanged file changes nothing");
  assert.ok(text.endsWith("\n"));
});

test("path under the app home, either slash", () => {
  assert.equal(A.netPrefsPath("/home/u/.config/herdr-app/"), "/home/u/.config/herdr-app/data/docker-sbx/network.json");
  assert.equal(A.netPrefsPath("C:\\Users\\u\\herdr"), "C:\\Users\\u\\herdr/data/docker-sbx/network.json");
});

test("the badge counts what the panel shows: ignored requests don't count, from the shared file", () => {
  const approvals = [ap("a", "telemetry.example.com:443"), ap("b", "api.example.org:443")];
  const prefs = A.parseNetPrefs(A.formatNetPrefs({ ignore: [{ host: "telemetry.example.com", port: 443 }] }));
  assert.equal(prefs.ignore.length, 1);
  assert.equal(splitApprovals(approvals, prefs.ignore).visible.length, 1);
  assert.equal(splitApprovals(approvals, []).visible.length, 2, "without the list (the old button) both count");
});

test("new approvals: none on the first look, then only ones not seen", () => {
  const first = A.newApprovals(undefined, [ap("a"), ap("b")]);
  assert.deepEqual(first.fresh, []);
  assert.deepEqual(first.seen, ["network:a", "network:b"]);
  assert.equal(first.changed, true);
  const same = A.newApprovals(first.seen, [ap("b"), ap("a")]);
  assert.deepEqual(same.fresh, []);
  assert.equal(same.changed, false);
  const more = A.newApprovals(same.seen, [ap("a"), ap("b"), ap("c"), ap("c")]);
  assert.deepEqual(more.fresh.map(a => a.id), ["network:c"]);
  // c answered, then asked again: new again
  const gone = A.newApprovals(more.seen, [ap("a"), ap("b")]);
  assert.deepEqual(gone.fresh, []);
  assert.equal(gone.changed, true);
  assert.deepEqual(A.newApprovals(gone.seen, [ap("a"), ap("b"), ap("c")]).fresh.map(a => a.id), ["network:c"]);
  assert.deepEqual(A.newApprovals([], []), { seen: [], fresh: [], changed: false });
});

test("new approvals from sbx's real JSON (captured with sbx 0.55)", async () => {
  const fs = await import("node:fs");
  const list = parseApprovals(fs.readFileSync(new URL("./fixtures/sbx-0.55-json/approval-ls-live.json", import.meta.url), "utf8"));
  assert.equal(list.length, 1);
  const r = A.newApprovals([], list);
  assert.equal(r.fresh.length, 1);
  assert.equal(A.alertMessage(r.fresh, 1).title, "Network approval waiting");
  assert.match(A.alertMessage(r.fresh, 1).body, /^example\.com:443 from hds-test-a\./);
});

test("alert message", () => {
  assert.equal(A.alertMessage([], 0), null);
  const one = A.alertMessage([ap("a")], 1);
  assert.equal(one.title, "Network approval waiting");
  assert.equal(one.body, "a.example.com:443 from s1. Open Docker Sandboxes › Network to allow or dismiss.");
  const many = A.alertMessage([ap("a"), ap("b")], 5);
  assert.equal(many.title, "5 network approvals waiting");
  assert.match(many.body, /^a\.example\.com:443 from s1 and 1 more\./);
  assert.match(A.alertMessage([{ id: "x", title: "", sandbox: null }], 1).body, /^a destination\./);
});
