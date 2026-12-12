// The section views are mixed into one panel class (main.js copies each view's methods onto it),
// so two views defining the same method name silently replace one another.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const dir = new URL("../mods/docker-sbx/views/", import.meta.url);
const METHOD = /^  (?:static )?(?:async )?(?:get |set )?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/gm;

test("no two section views define the same method", () => {
  const definedIn = new Map();
  for (const f of readdirSync(dir).filter(f => f.endsWith(".js"))) {
    for (const m of readFileSync(new URL(f, dir), "utf8").matchAll(METHOD)) {
      if (m[1] === "constructor") continue;
      definedIn.set(m[1], [...(definedIn.get(m[1]) ?? []), f]);
    }
  }
  const dup = [...definedIn].filter(([, fs]) => new Set(fs).size > 1).map(([k, fs]) => `${k}: ${[...new Set(fs)].join(", ")}`);
  assert.deepEqual(dup, []);
});

test("the create form checks folders with its own method", () => {
  const src = readFileSync(new URL("create.js", dir), "utf8");
  assert.match(src, /async checkFolder\(path\)/);
  assert.doesNotMatch(src, /this\.runCheck\(/);
});
