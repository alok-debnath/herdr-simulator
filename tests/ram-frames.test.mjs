import test from "node:test";
import assert from "node:assert/strict";
import { lstatSync, existsSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ramFrames } from "../mods/herdr-simulator/ram-frames.mjs";

function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), "herdr-test-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

function frame(index) {
  const png = Buffer.alloc(25);
  png.writeUInt32BE(540, 16);
  png.writeUInt32BE(1200, 20);
  png[24] = index;
  return { png, turned: index % 4 };
}

test("Frame slots publish only the latest pending frame, wrap and clean up", { timeout: 4000 }, async (t) => {
  const folder = fixture(t);
  const paths = new Set();
  let resolve, reject;
  const ring = ramFrames("5554", (packet) => resolve(packet), (err) => reject(err), folder);
  assert.ok(ring);
  t.after(() => ring.close());
  for (let index = 1; index <= 20; index++) {
    const next = new Promise((yes, no) => { resolve = yes; reject = no; });
    if (index === 1) ring.offer(frame(0));
    ring.offer(frame(index));
    const packet = await next;
    const slot = (index - 1) % 16;
    const path = join(folder, `ram-5554-${slot}.jpg`);
    paths.add(lstatSync(path).isSymbolicLink() ? readlinkSync(path) : path);
    assert.equal(packet.png.length, 0);
    assert.equal(ring.last, packet);
    assert.ok(packet.header.includes(`X-Slot: ${slot} 540 1200\r\nX-Rotation: ${index % 4}\r\n`));
    assert.deepEqual(readFileSync(path), frame(index).png);
  }
  assert.equal(paths.size, 16);
  ring.close();
  assert.deepEqual(readdirSync(folder), []);
  for (const path of paths) assert.equal(existsSync(path), false);
});

test("a conflicting file is preserved and partially created links are removed", (t) => {
  const folder = fixture(t);
  const path = join(folder, "ram-5554-3.jpg");
  writeFileSync(path, "existing");
  try {
    const ring = ramFrames("5554", assert.fail, assert.fail, folder);
    assert.ok(ring);
    ring.close();
    assert.fail("Should reject a conflicting file");
  } catch (error) {
    assert.match(error.message, /Frame path already in use/);
  }
  assert.deepEqual(readdirSync(folder), ["ram-5554-3.jpg"]);
  assert.equal(readFileSync(path, "utf8"), "existing");
});
