// Stale workspace validation in New sandbox (reported on Windows).
import assert from "node:assert/strict";
import test from "node:test";
import { CheckBook, currentErrors, pathKey, sameRequest, samePath, wsEdited, wsInitial, wsNameChanged, wsUseDefault } from "../mods/docker-sbx/lib/wsform.js";
import { suggestWorkspace } from "../mods/docker-sbx/lib/paths.js";

/** The form glue of views/create.js, minus drawing: enough to replay the reported steps. */
function form(platform, base, homeDir) {
  const f = { name: "", workspace: "", ws: wsInitial(), book: new CheckBook(platform), errors: [] };
  const suggest = () => (f.name ? suggestWorkspace(base, f.name, { platform, home: homeDir }) : null);
  const tidy = () => { f.errors = currentErrors(f.errors, [f.workspace], platform); };
  return {
    f,
    typeName(n) { f.name = n; const next = wsNameChanged(f.ws, f.workspace, suggest()); if (next != null) f.workspace = next; tidy(); },
    typeWorkspace(p) { f.workspace = p; wsEdited(f.ws, p); tidy(); },
    useDefault() { f.workspace = wsUseDefault(f.ws, suggest()); tidy(); },
    // The submit step's verdict for a missing folder, as views/create.js records it.
    submitMissing() { f.errors.push({ field: "workspace", path: f.workspace, text: `${f.workspace} doesn't exist yet.`, create: f.workspace }); },
    shownErrors() { return currentErrors(f.errors, [f.workspace], platform).map(e => e.text); },
  };
}

test("reported reproduction: a new name no longer shows the old folder's error (Windows)", () => {
  const u = form("win32", "C:\\Development", "C:\\Users\\u");
  u.typeName("test123"); u.useDefault();
  assert.equal(u.f.workspace, "C:\\Development\\test123");
  u.submitMissing();
  assert.deepEqual(u.shownErrors(), ["C:\\Development\\test123 doesn't exist yet."]);
  u.typeName("test242424234");
  assert.equal(u.f.workspace, "C:\\Development\\test242424234", "derived path follows the name");
  assert.deepEqual(u.shownErrors(), [], "stale error gone without reopening the form");
});

test("rapid name changes: the derived path follows every keystroke; errors never leak across", () => {
  const u = form("linux", "~/work", "/home/u");
  u.typeName("a"); u.useDefault(); u.submitMissing();
  for (const n of ["ab", "abc", "abcd", "abc", "ab"]) { u.typeName(n); assert.equal(u.f.workspace, `/home/u/work/${n}`); assert.deepEqual(u.shownErrors(), []); }
  u.typeName("a");
  assert.deepEqual(u.shownErrors(), [], "a dropped error isn't resurrected; the next check or submit reports afresh");
});

test("manual workspace is preserved when the name changes, until Use default is pressed", () => {
  const u = form("darwin", "/Users/u/dev", "/Users/u");
  u.typeName("one"); u.useDefault();
  u.typeWorkspace("/Volumes/ext/project");
  u.typeName("two");
  assert.equal(u.f.workspace, "/Volumes/ext/project");
  u.useDefault();
  assert.equal(u.f.workspace, "/Users/u/dev/two");
  u.typeName("three");
  assert.equal(u.f.workspace, "/Users/u/dev/three");
});

test("a typed path equal to nothing derived never starts following the name", () => {
  const u = form("linux", "/srv", "/home/u");
  u.typeWorkspace("/srv/x"); u.typeName("y");
  assert.equal(u.f.workspace, "/srv/x");
});

test("out-of-order check answers: only the newest check of a path is kept", () => {
  const b = new CheckBook("linux");
  const t1 = b.begin("/p"), t2 = b.begin("/p");
  assert.equal(b.accept("/p", t2, { exists: true }), true);
  assert.equal(b.accept("/p", t1, { exists: false }), false, "older answer arriving later is dropped");
  assert.deepEqual(b.get("/p"), { exists: true });
});

test("checks of different paths don't overwrite each other; display looks up the current path only", () => {
  const b = new CheckBook("win32");
  const ta = b.begin("C:\\Development\\test123"), tb = b.begin("C:\\Development\\test242424234");
  b.accept("C:\\Development\\test242424234", tb, { exists: true });
  b.accept("C:\\Development\\test123", ta, { exists: false });
  assert.deepEqual(b.get("c:/development/test242424234/"), { exists: true }, "Windows: case and slashes don't matter");
  assert.deepEqual(b.get("C:\\Development\\test123"), { exists: false });
});

test("repeated validation and folder creation: forget, then the fresh check wins", () => {
  const b = new CheckBook("linux");
  const old = b.begin("/w/new");
  b.accept("/w/new", old, { exists: false });
  const late = b.begin("/w/new");          // a second Check press still running
  b.forget("/w/new");                       // the folder was just created
  assert.equal(b.get("/w/new"), null);
  assert.equal(b.pending("/w/new"), true);
  const fresh = b.begin("/w/new");
  assert.equal(b.accept("/w/new", late, { exists: false }), false, "pre-creation answer can't come back");
  b.accept("/w/new", fresh, { exists: true });
  assert.deepEqual(b.get("/w/new"), { exists: true });
});

test("errors without a path (name, agent, result) are untouched; path errors need a shown path", () => {
  const errs = [{ field: "name", text: "n" }, { field: "workspace", path: "/a", text: "a" }, { field: "workspace", path: "/b", text: "b" }];
  assert.deepEqual(currentErrors(errs, ["/b"], "linux").map(e => e.text), ["n", "b"]);
  assert.deepEqual(currentErrors(errs, [], "linux").map(e => e.text), ["n"]);
  assert.deepEqual(currentErrors(errs, ["/A"], "linux").map(e => e.text), ["n"], "Linux is case-sensitive");
});

test("path keys per platform", () => {
  assert.equal(pathKey("C:/Dev/", "win32"), "c:\\dev");
  assert.equal(pathKey("C:", "win32"), "c:\\");
  assert.equal(pathKey("/", "linux"), "/");
  assert.equal(samePath("/Users/A", "/Users/a", "darwin"), false, "macOS volumes can be case-sensitive: treat as different");
  assert.equal(samePath("\\\\srv\\share\\x\\", "\\\\SRV\\share\\x", "win32"), true);
});

test("submission is refused when the form changed during checking", () => {
  const a = { name: "x", workspaces: [{ host: "/w/x", target: null, readOnly: false }] };
  assert.equal(sameRequest(a, structuredClone(a), "linux"), true);
  assert.equal(sameRequest(a, { ...a, name: "y" }, "linux"), false);
  assert.equal(sameRequest(a, { ...a, workspaces: [{ host: "/w/y", target: null, readOnly: false }] }, "linux"), false);
  assert.equal(sameRequest(a, { ...a, workspaces: [{ host: "/w/x", target: null, readOnly: true }] }, "linux"), false);
});

test("Use default with no default folder or no name leaves the field alone", () => {
  const ws = wsInitial();
  assert.equal(wsUseDefault(ws, null), null);
  assert.equal(ws.auto, false);
  assert.equal(wsNameChanged(ws, "", "/x"), null);
});
