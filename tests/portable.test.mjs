import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { createConnection } from "node:net";
import { once } from "node:events";
import { setTimeout as pause } from "node:timers/promises";
import { sdkPaths } from "../mods/herdr-simulator/device-tools.mjs";
import { bitmap, HEADER, requestFormat } from "../mods/herdr-simulator/capture.mjs";
import { InputQueue } from "../mods/herdr-simulator/input-queue.js";
import { jpegSize, multipart } from "../mods/herdr-simulator/mjpeg.mjs";

test("SDK discovery respects platform defaults, spaces and Android overrides", () => {
  assert.equal(sdkPaths("win32", {}, "C:\\Users\\Ada L").adb, "C:\\Users\\Ada L\\AppData\\Local\\Android\\Sdk\\platform-tools\\adb.exe");
  assert.equal(sdkPaths("win32", { ANDROID_HOME: "D:\\Android SDK" }, "C:\\Users\\Ada").emulator, "D:\\Android SDK\\emulator\\emulator.exe");
  assert.equal(sdkPaths("darwin", {}, "/Users/me").adb, "/Users/me/Library/Android/sdk/platform-tools/adb");
  assert.equal(sdkPaths("linux", { ANDROID_AVD_HOME: "/avds" }, "/home/me").avds, "/avds");
  assert.equal(sdkPaths("linux", { ANDROID_SDK_ROOT: "/alt" }, "/home/me").emulator, "/alt/emulator/emulator");
});

test("bitmap wrapper leaves the pixels untouched with top-down RGBA masks", () => {
  const pixels = Buffer.from([255, 0, 0, 255, 0, 0, 255, 255]);
  const data = Buffer.concat([Buffer.alloc(HEADER), pixels]);
  const image = bitmap(1, 2, data);
  assert.deepEqual(image.subarray(HEADER), pixels);
  assert.equal(image.readInt32LE(22), -2);
  assert.equal(image.readUInt32LE(54), 255);
  assert.equal(image.readUInt32LE(62), 0xff0000);
  assert.deepEqual([...requestFormat(1200)], [8, 0, 24, 176, 9, 32, 176, 9]);
  const url = "file:///tmp/" + "a".repeat(160);
  assert.ok(requestFormat(1200, url).includes(Buffer.from(url)));
});

test("drag backpressure preserves gesture boundaries and keyboard order", async () => {
  const sent = [];
  const queue = new InputQueue(async (event) => { sent.push(event); }, assert.fail);
  queue.send("down");
  for (let i = 0; i < 1000; i++) queue.send(i, true);
  queue.send("key");
  queue.send(1000, true);
  await queue.send("up");
  assert.deepEqual(sent, ["down", 999, "key", 1000, "up"]);
  await queue.send("again");
  assert.equal(sent.at(-1), "again");
});

// Minimal SOF for the parser. No pixel decoder is needed in the relay.
const jpeg = Buffer.from([255,216,255,192,0,11,8,3,32,1,104,1,1,17,0,255,217]);
const part = Buffer.concat([Buffer.from(`--frame\r\nContent-Length: ${jpeg.length}\r\n\r\n`), jpeg, Buffer.from("\r\n")]);

test("MJPEG handles all split points, adjacent frames and malformed lengths", () => {
  assert.deepEqual(jpegSize(jpeg), { width: 360, height: 800 });
  assert.equal(jpegSize(Buffer.alloc(10)), null);
  for (let i = 0; i <= part.length; ++i) {
    const received = [];
    const push = multipart((frame) => received.push(frame));
    push(part.subarray(0, i));
    push(Buffer.concat([part.subarray(i), part]));
    assert.deepEqual(received, [jpeg, jpeg]);
  }
  assert.throws(() => multipart(assert.fail)(Buffer.from("Content-Length: 999999999\r\n\r\n")));
});

test("launcher in a path with spaces relays MJPEG and removes slots on disconnect", { timeout: 10000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "herdr test "));
  const mod = join(dir, "herdr-simulator");
  const screen = join(dir, "herdr-simulator-screen");
  mkdirSync(screen);
  cpSync(new URL("../mods/herdr-simulator/", import.meta.url), mod, { recursive: true });
  const server = createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "multipart/x-mixed-replace; boundary=frame" });
    res.write(part.subarray(0, 10));
    res.write(part.subarray(10));
  });
  t.after(() => {
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}/helper/test/stream.mjpeg`;
  const { stdout } = await promisify(execFile)(process.execPath, [join(mod, "device-tools.mjs"), "ios-stream", url, "ios-panel"],
    { env: { ...process.env, XDG_RUNTIME_DIR: "" }, timeout: 4000 });
  const client = createConnection(Number(stdout), "127.0.0.1");
  t.after(() => client.destroy());
  client.write("GET / HTTP/1.1\r\n\r\n");
  let text = "";
  for await (const chunk of client) {
    text += chunk;
    if (text.includes("\r\n\r\n")) {
      assert.deepEqual(readFileSync(join(screen, "ram-ios-panel-0.jpg")), jpeg);
      break;
    }
  }
  assert.match(text, /X-Slot: 0 360 800/);
  const link = join(screen, "ram-ios-panel-0.jpg");
  // The iterator closed the client. Allow time for the detached helper to exit.
  for (let i = 0; i < 40 && existsSync(link); i++) await pause(25);
  assert.equal(existsSync(link), false);
});
