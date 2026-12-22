import test from "node:test";
import assert from "node:assert/strict";
import { lstatSync, existsSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ramFrames, shown } from "../mods/herdr-simulator/ram-frames.mjs";
import { pictureDirectory } from "../mods/herdr-simulator/capture.mjs";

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

const named = (packet) => /X-Frame: (\S+) /.exec(packet.header)[1];
const seqOf = (packet) => Number(/X-Seq: (\d+)/.exec(packet.header)[1]);

test("Each frame gets its own file, made before use; old ones go and close cleans up", { timeout: 4000 }, async (t) => {
  const folder = fixture(t);
  const names = new Set();
  let resolve, reject;
  const start = performance.now();
  const ring = ramFrames("5554", (packet) => resolve(packet), (err) => reject(err), folder);
  assert.ok(ring);
  t.after(() => ring.close());
  // Names for the next frames exist before any frame does.
  assert.equal(readdirSync(folder).filter((name) => name.startsWith("ram-5554-")).length, 16);
  for (let index = 1; index <= 20; index++) {
    const next = new Promise((yes, no) => { resolve = yes; reject = no; });
    if (index === 1) ring.offer(frame(0));
    ring.offer(frame(index));
    const packet = await next;
    if (index === 1) assert.ok(performance.now() - start >= 155, "a new name is used only after the watcher saw it");
    const name = named(packet);
    assert.match(name, /^ram-5554-[0-9a-f]{6}-\d+\.jpg$/);
    assert.ok(!names.has(name));
    names.add(name);
    assert.equal(seqOf(packet), index - 1);
    assert.equal(packet.png.length, 0);
    assert.equal(ring.last, packet);
    assert.ok(packet.header.includes(`X-Frame: ${name} 540 1200\r\nX-Seq: ${index - 1}\r\nX-Rotation: ${index % 4}\r\n`));
    assert.deepEqual(readFileSync(join(folder, name)), frame(index).png);
  }
  // Without reports, only the newest four published frames stay.
  const kept = [...names].filter((name) => existsSync(join(folder, name)));
  assert.deepEqual(kept, [...names].slice(-4));
  ring.close();
  assert.deepEqual(readdirSync(folder), []);
});

// Hosts without a private folder for pictures use hard links instead.
test("Links a crashed run left are removed; other files are kept", { skip: !pictureDirectory() && "no private picture folder" }, (t) => {
  const folder = fixture(t);
  const ring = ramFrames("5554", assert.fail, assert.fail, folder);
  const left = readdirSync(folder).filter((name) => name.startsWith("ram-"));
  // Leave links behind as a crash would, and a file that is not ours.
  writeFileSync(join(folder, "ram-5554-mine.jpg"), "existing");
  const again = ramFrames("5554", assert.fail, assert.fail, folder);
  t.after(() => again.close());
  for (const name of left) assert.equal(lstatSync(join(folder, name), { throwIfNoEntry: false }), undefined);
  assert.equal(readFileSync(join(folder, "ram-5554-mine.jpg"), "utf8"), "existing");
  ring.close();
});

// Herdr reloads a picture when its path is reported changed, so filling a
// frame's file must report nothing: only its name being made and removed.
test("Writing a frame does not report the path a view draws", { skip: process.platform !== "darwin" && "macOS file events" }, async (t) => {
  const folder = fixture(t);
  const events = [];
  const packets = {};
  const ring = ramFrames("5554", (packet) => packets.next(packet), assert.fail, folder);
  t.after(() => ring.close());
  await new Promise((resolve) => setTimeout(resolve, 300));
  const watcher = watch(folder, (_type, name) => events.push(name));
  t.after(() => watcher.close());
  await new Promise((resolve) => setTimeout(resolve, 300));
  events.length = 0;
  const [packet] = await pump(ring, packets, 0, 1);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.ok(!events.includes(named(packet)));
});

// Publishes frames as fast as the ring lets them out; resolves with the
// packets, or stops after `ms` when the ring waits for a view's report.
function pump(ring, packets, from, count, ms = 600) {
  return new Promise((resolve) => {
    const got = [];
    let index = from;
    // Once stopped, a frame let out late must not offer more.
    const timer = setTimeout(() => { packets.next = () => {}; resolve(got); }, ms);
    packets.next = (packet) => {
      got.push(packet);
      if (got.length === count) { clearTimeout(timer); resolve(got); }
      else ring.offer(frame(++index % 256));
    };
    ring.offer(frame(index % 256));
  });
}

test("A frame a view draws keeps its file, and the ring waits for the view", { timeout: 8000 }, async (t) => {
  const folder = fixture(t);
  const packets = {};
  const ring = ramFrames("5554", (packet) => packets.next(packet), assert.fail, folder);
  t.after(() => ring.close());
  ring.setRate(1000);
  const [first] = await pump(ring, packets, 0, 1);
  const drawn = readFileSync(join(folder, named(first)));
  ring.hold("view", [0]);
  // Every later frame may still reach the view: at most 24 wait, then the ring stops.
  const more = [...await pump(ring, packets, 1, 40, 900)];
  assert.equal(more.length, 23);
  // The view draws frames 0 and 23: 1..22 go.
  ring.hold("view", [0, 23]);
  for (const packet of more.slice(0, -1)) assert.equal(existsSync(join(folder, named(packet))), false);
  assert.ok(existsSync(join(folder, named(more.at(-1)))));
  const after = await pump(ring, packets, 100, 10, 2000);
  assert.equal(after.length, 10);
  assert.deepEqual(readFileSync(join(folder, named(first))), drawn);
});

test("A view that stops reporting while a frame waits is dropped after a second", { timeout: 8000 }, async (t) => {
  const folder = fixture(t);
  const packets = {};
  const ring = ramFrames("5554", (packet) => packets.next(packet), assert.fail, folder);
  t.after(() => ring.close());
  ring.setRate(1000);
  await pump(ring, packets, 0, 1);
  ring.hold("view", [0]);
  assert.equal((await pump(ring, packets, 1, 40, 900)).length, 23);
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
  await pump(ring, packets, 1, 40, 900);
  assert.equal((await pump(ring, packets, 50, 40, 1500)).length, 0);
  assert.ok(existsSync(join(folder, named(first))));
  ring.drop("view");
  assert.equal((await pump(ring, packets, 90, 3, 1500)).length, 3);
});

test("View reports parse strictly", () => {
  assert.deepEqual(shown("SHOWN 10 17 25"), [10, 17, 25]);
  assert.deepEqual(shown("SHOWN 0"), [0]);
  for (const bad of ["SHOWN", "SHOWN -1", "SHOWN 1  2", "SHOWN 1 2 3 4 5 6 7 8 9", "VIEW 540 60", "SHOWN 1e3"]) assert.equal(shown(bad), null);
});
