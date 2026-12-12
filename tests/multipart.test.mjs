import test from "node:test";
import assert from "node:assert/strict";
import { imageAspect, parts } from "../mods/herdr-simulator/multipart.js";

const enc = (s) => new Uint8Array(Buffer.from(s, "latin1"));
const png = new Uint8Array(24);
png.set([0x89, 0x50], 0);
new DataView(png.buffer).setUint32(16, 540);
new DataView(png.buffer).setUint32(20, 1200);
const frame = (body, extra = "") => {
  const head = enc(`--frame\r\n${extra}Content-Length: ${body.length}\r\n\r\n`);
  const out = new Uint8Array(head.length + body.length + 2);
  out.set(head);
  out.set(body, head.length);
  out.set(enc("\r\n"), head.length + body.length);
  return out;
};

test("parts survive every split point and several parts per chunk", () => {
  const stream = new Uint8Array([...frame(png), ...frame(new Uint8Array(0), "X-Slot: 3 540 1200\r\n")]);
  for (let at = 0; at <= stream.length; at++) {
    const seen = [];
    const push = parts((header, body) => seen.push([/X-Slot: (\d+)/.exec(header)?.[1] ?? null, body.length]), 16);
    push(stream.subarray(0, at));
    push(stream.subarray(at));
    assert.deepEqual(seen, [[null, 24], ["3", 0]]);
  }
});

test("bodies are copies, and garbage is refused", () => {
  let body;
  const push = parts((_h, b) => { body = b; });
  const bytes = frame(png);
  push(bytes);
  bytes.fill(0);
  assert.equal(imageAspect(body), 0.45);
  assert.throws(() => parts(() => {})(new Uint8Array(5000)), /Invalid simulator stream/);
  assert.throws(() => parts(() => {})(enc("Content-Length: 99999999999\r\n\r\n")), /display limit/);
});
