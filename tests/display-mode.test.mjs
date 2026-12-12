import test from "node:test";
import assert from "node:assert/strict";
import { TESTED_HERDR, displayChoice, toggled } from "../mods/herdr-simulator/display-mode.js";

const tested = TESTED_HERDR[0];

test("low latency starts by itself only on tested Herdr versions", () => {
  assert.equal(displayChoice(null, undefined, tested).mode, "fast");
  assert.equal(displayChoice(null, undefined, "9.9.9").mode, "compatible");
  assert.equal(displayChoice(null, undefined, null).mode, "compatible");
});

test("an explicit choice wins, and the old compatibility switch still counts", () => {
  assert.equal(displayChoice("fast", undefined, "9.9.9").mode, "fast");
  assert.equal(displayChoice("compatible", undefined, tested).mode, "compatible");
  assert.equal(displayChoice(null, true, tested).mode, "compatible");
  assert.equal(displayChoice(null, false, tested).mode, "fast");
  assert.equal(displayChoice("bogus", undefined, tested).explicit, false);
});

test("toggling back to the automatic choice clears the preference", () => {
  assert.equal(toggled(displayChoice(null, undefined, tested)), "compatible");
  assert.equal(toggled(displayChoice("compatible", undefined, tested)), null);
  assert.equal(toggled(displayChoice(null, undefined, "9.9.9")), "fast");
  assert.equal(toggled(displayChoice("fast", undefined, "9.9.9")), null);
});
