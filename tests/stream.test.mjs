import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { messages, screenshot, send } from "../mods/herdr-simulator/frames.mjs";

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === "herdr") return { shortCircuit: true, url: "data:text/javascript,export const exec=null,appHome=null" };
    return next(name, context);
  },
});
const { AdbInput, waitForDisplay } = await import("../mods/herdr-simulator/android.js");
hooks.deregister();

test("split headers and multiple messages in one chunk", () => {
  const frames = [];
  const parse = messages((frame) => frames.push([...frame]));
  const bytes = Buffer.from([0,0,0,0,3,1,2,3,0,0,0,0,2,4,5]);
  for (let split = 1; split < bytes.length; ++split) {
    parse(bytes.subarray(0, split));
    parse(bytes.subarray(split));
    assert.deepEqual(frames.splice(0), [[1,2,3], [4,5]]);
  }
});

test("frame rotation controls native touch coordinates including 180 degree turns", () => {
  const input = new AdbInput("test", { width: 1080, height: 2400 });
  input.socket = {};
  const expected = [[0,0], [1079,0], [1079,2399], [0,2399]];
  for (const r of [1,3,2,0]) {
    const rotation = r ? [8,r] : [];
    const message = Buffer.from([10,2+rotation.length,18,rotation.length,...rotation,34,2,137,80]);
    const { png, turned } = screenshot(message);
    assert.deepEqual([...png], [137,80]);
    input.showFrame(turned, false);
    const [x,y] = expected[r];
    assert.deepEqual(input.panel({ x: 0, y: 0 }), { x,y });
    assert.deepEqual(input.panel({ x: 1, y: 1 }), { x: 1079-x, y: 2399-y });
  }
  assert.equal(screenshot(Buffer.from([34,1,1])).turned, null);
});

test("a blocked viewer gets the final frame without intermediate backlog", () => {
  const writes = [];
  const callbacks = [];
  const socket = {
    cork() {}, uncork() {},
    write(data, done) { writes.push(data); if (done) callbacks.push(done); },
  };
  for (let png = 0; png < 100; ++png) send(socket, { header: "frame", png });
  assert.deepEqual(writes, ["frame", 0, "\r\n"]);
  callbacks.shift()();
  callbacks.shift()();
  assert.deepEqual(writes, ["frame", 0, "\r\n", "frame", 99, "\r\n"]);
});

test("Android can take several seconds to report physical dimensions", async () => {
  let time = 0;
  const size = await waitForDisplay(
    async () => time < 8000 ? "" : "Physical size: 1080x2400\nOverride size: 720x1600",
    async (ms) => { time += ms; }, () => true, () => time,
  );
  assert.equal(time, 8000);
  assert.deepEqual(size, { width: 1080, height: 2400 });
});

test("switching devices or hiding the panel cancels startup", async () => {
  let active = true;
  const size = await waitForDisplay(async () => {
    active = false;
    return "1080x2400";
  }, assert.fail, () => active);
  assert.equal(size, null);
});

test("an unavailable Android display gets a recovery action after 45 seconds", async () => {
  let time = 0;
  await assert.rejects(waitForDisplay(async () => "0x0", async (ms) => {
    time += ms;
  }, () => true, () => time), /try again/);
  assert.equal(time, 45000);
});
