import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assets, build, folder, listed, paneRecipe } from "../scripts/gallery.mjs";

test("herdr-simulator-pane matches the root mods, recipe and keys", () => {
  const files = build();
  const extra = listed().filter((name) => !assets.has(name) && !(name in files));
  assert.deepEqual(extra, [], "Stale files. Run: node scripts/gallery.mjs");
  for (const [name, body] of Object.entries(files)) {
    // Windows checkouts may convert line endings in both copies alike.
    const disk = readFileSync(join(folder, name), "utf8").replaceAll("\r\n", "\n");
    assert.equal(disk, body.replaceAll("\r\n", "\n"), name + " is out of date. Run: node scripts/gallery.mjs");
  }
  for (const asset of assets) assert.ok(listed().includes(asset), "Missing " + asset);
});

test("pane recipe drops the layout and keeps pane-only text", () => {
  const text = paneRecipe("# Herdr Simulator\n<!-- layout-only -->\nL\n<!-- /layout-only -->\n<!-- pane-only\nP\n-->\nrest\n");
  assert.equal(text, "# Herdr Simulator pane\nP\nrest\n");
  assert.throws(() => paneRecipe("# Herdr Simulator\n"), /markers/);
  const crlf = "# Herdr Simulator\n<!-- layout-only -->\nL\n<!-- /layout-only -->\n<!-- pane-only\nP\n-->\n".replaceAll("\n", "\r\n");
  assert.equal(paneRecipe(crlf), "# Herdr Simulator pane\nP\n");
  const keys = JSON.parse(build()["keys.json"]);
  assert.deepEqual(Object.keys(keys), ["global"]);
  assert.ok(!build()["RECIPE.md"].includes("tabs-herdr-simulator"));
});
