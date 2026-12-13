import test from "node:test";
import assert from "node:assert/strict";
import { lstatSync, existsSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ramFrames, shown } from "../mods/herdr-simulator/ram-frames.mjs";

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
    assert.ok(packet.header.includes(`X-Slot: ${slot} 540 1200\r\nX-Seq: ${index - 1}\r\nX-Rotation: ${index % 4}\r\n`));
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

// Publishes frames as fast as the ring lets them out; resolves with the slot
// of each, or stops after `ms` when the ring waits for a view's report.
function pump(ring, packets, from, count, ms = 600) {
  return new Promise((resolve) => {
    const slots = [];
    let index = from;
    const timer = setTimeout(() => resolve(slots), ms);
    packets.next = (packet) => {
      slots.push(Number(/X-Slot: (\d+)/.exec(packet.header)[1]));
      if (slots.length === count) { clearTimeout(timer); resolve(slots); }
      else ring.offer(frame(++index % 256));
    };
    ring.offer(frame(index % 256));
  });
}

test("A frame a view still draws is never rewritten, and the ring waits for the view", { timeout: 8000 }, async (t) => {
  const folder = fixture(t);
  const packets = {};
  const ring = ramFrames("5554", (packet) => packets.next(packet), assert.fail, folder);
  t.after(() => ring.close());
  ring.setRate(1000);
  const [first] = await pump(ring, packets, 0, 1);
  const drawn = readFileSync(join(folder, `ram-5554-${first}.jpg`));
  ring.hold("view", [0]);
  // Every later frame may still reach the view: the ring fills, then waits.
  const more = await pump(ring, packets, 1, 40);
  assert.equal(more.length, 15);
  assert.ok(!more.includes(first));
  // The view draws frames 0 and 15: 1..14 go back to the ring once cold.
  ring.hold("view", [0, 15]);
  const after = await pump(ring, packets, 100, 14, 2000);
  assert.equal(after.length, 14);
  assert.ok(!after.includes(first) && !after.includes(more.at(-1)));
  assert.deepEqual(readFileSync(join(folder, `ram-5554-${first}.jpg`)), drawn);
});

test("A view that stops reporting while a frame waits is dropped after a second", { timeout: 8000 }, async (t) => {
  const folder = fixture(t);
  const packets = {};
  const ring = ramFrames("5554", (packet) => packets.next(packet), assert.fail, folder);
  t.after(() => ring.close());
  ring.setRate(1000);
  await pump(ring, packets, 0, 1);
  ring.hold("view", [0]);
  assert.equal((await pump(ring, packets, 1, 40)).length, 15);
  const late = await pump(ring, packets, 50, 5, 2500);
  assert.equal(late.length, 5);
});

test("A paused view keeps its frames however long", { timeout: 8000 }, async (t) => {
  const folder = fixture(t);
  const packets = {};
  const ring = ramFrames("5554", (packet) => packets.next(packet), assert.fail, folder);
  t.after(() => ring.close());
  ring.setRate(1000);
  const [first] = await pump(ring, packets, 0, 1);
  ring.hold("view", [0]);
  ring.pause("view");
  await pump(ring, packets, 1, 40);
  const later = await pump(ring, packets, 50, 40, 1500);
  assert.equal(later.length, 0);
  ring.drop("view");
  const freed = await pump(ring, packets, 90, 3, 1500);
  assert.equal(freed.length, 3);
  assert.ok(first >= 0);
});

test("View reports parse strictly", () => {
  assert.deepEqual(shown("SHOWN 10 17 25"), [10, 17, 25]);
  assert.deepEqual(shown("SHOWN 0"), [0]);
  for (const bad of ["SHOWN", "SHOWN -1", "SHOWN 1  2", "SHOWN 1 2 3 4 5 6 7 8 9", "VIEW 540 60", "SHOWN 1e3"]) assert.equal(shown(bad), null);
});
