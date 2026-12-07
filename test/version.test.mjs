import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { VERSION } from "../mods/docker-sbx/lib/version.js";

const read = f => readFile(new URL(`../${f}`, import.meta.url), "utf8");

test("one version everywhere", async () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
  assert.equal(JSON.parse(await read("package.json")).version, VERSION);
  assert.match(await read("CHANGELOG.md"), new RegExp(`^## \\[?${VERSION.replace(/\./g, "\\.")}\\]?`, "m"));
  assert.equal(JSON.parse(await read("package.json")).license, "0BSD");
  assert.match(await read("LICENSE"), /Zero-Clause BSD|permission to use, copy, modify/i);
});
