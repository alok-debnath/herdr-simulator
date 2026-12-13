import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http2";
import { createConnection } from "node:net";
import { fork } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as pause } from "node:timers/promises";

test("Android bridge streams to two views, resizes and releases a disconnected touch", { timeout: 10000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "sim test "));
  const home = join(root, "linked home");
  mkdirSync(join(root, "actual"));
  symlinkSync(join(root, "actual"), home, process.platform === "win32" ? "junction" : "dir");
  const mod = join(home, "mods", "herdr-simulator");
  const folder = join(home, "mods", "herdr-simulator-screen");
  const discovery = join(home, "avd", "running");
  mkdirSync(discovery, { recursive: true });
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "mod.json"), "{}");
  // A second Herdr home viewing the same emulator through the same helper.
  const other = join(root, "other home");
  const otherFolder = join(other, "mods", "herdr-simulator-screen");
  mkdirSync(otherFolder, { recursive: true });
  writeFileSync(join(otherFolder, "mod.json"), "{}");
  cpSync(new URL("../mods/herdr-simulator/", import.meta.url), mod, { recursive: true });

  const server = createServer();
  const calls = [];
  let screenshots = null;
  const png = Buffer.alloc(24);
  png.writeUInt32BE(540, 16);
  png.writeUInt32BE(1200, 20);
  const img = Buffer.from([10, 4, 18, 2, 8, 3, 34, png.length, ...png]);
  server.on("stream", (stream, headers) => {
    stream.on("error", () => {});
    const body = [];
    stream.on("data", (bytes) => body.push(bytes));
    stream.on("end", () => {
      const method = headers[":path"].split("/").pop();
      calls.push([method, Buffer.concat(body)]);
      stream.respond({ ":status": 200, "content-type": "application/grpc" });
      if (method === "streamScreenshot") {
        screenshots = stream;
        stream.write(Buffer.from([0, 0, 0, 0, img.length]));
        stream.write(img);
      } else stream.end();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  writeFileSync(join(discovery, "pid_test.ini"), "port.serial=7777\r\ngrpc.port=" + server.address().port + "\r\n");
  const child = fork(join(mod, "android-stream.mjs"), ["7777", "0", "432"], {
    env: { ...process.env, XDG_RUNTIME_DIR: home }, stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const sockets = [];
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    server.close();
    if (child.exitCode === null && child.signalCode === null) {
      const done = once(child, "exit");
      child.kill();
      await done;
    }
    rmSync(root, { recursive: true, force: true });
  });
  const [port] = await once(child, "message");
  function connect() {
    const s = createConnection(port, "127.0.0.1");
    sockets.push(s);
    return s;
  }
  const view = connect();
  let seen = "";
  view.on("data", (data) => { seen += data; });
  view.write("GET /ram/" + encodeURIComponent(home.replaceAll("\\", "/")) + " HTTP/1.1\r\n");
  view.write("X-Width: 432\r\n\r\n");
  async function until(condition) {
    for (let i = 0; i < 150; i++) {
      if (condition()) return;
      await pause(20);
    }
    assert.fail("Timed out waiting for the bridge");
  }
  await until(() => seen.includes("X-Frame: ram-"));
  assert.match(seen, /X-Rotation: 3/);
  const second = connect();
  let secondSeen = "";
  second.on("data", (data) => { secondSeen += data; });
  second.write("GET /ram/" + encodeURIComponent(other.replaceAll("\\", "/")) + " HTTP/1.1\r\nX-Width: 432\r\n\r\n");
  await until(() => secondSeen.includes("X-Frame: ram-"));
  assert.deepEqual(readFileSync(join(otherFolder, /X-Frame: (\S+) /.exec(secondSeen)[1])), png);
  // A folder that is not a screen mod gets plain image bytes, no links.
  const stranger = connect();
  let strangerSeen = Buffer.alloc(0);
  stranger.on("data", (data) => { strangerSeen = Buffer.concat([strangerSeen, data]); });
  stranger.write("GET /ram/" + encodeURIComponent(root.replaceAll("\\", "/")) + " HTTP/1.1\r\n\r\n");
  await until(() => strangerSeen.includes(png));
  assert.ok(!strangerSeen.includes("X-Frame"));
  second.destroy();
  stranger.destroy();
  const drawn = join(folder, /X-Frame: (\S+) /.exec(seen)[1]);
  assert.deepEqual(readFileSync(drawn), png);
  const before = calls.length;
  view.write("VIEW 528 60\n");
  await until(() => calls.length > before);
  // Hidden: the view keeps its connection and slots while capture stops.
  const opened = () => calls.filter(([method]) => method === "streamScreenshot").length;
  const streams = opened();
  view.write("VIEW 528 0\n");
  await pause(150);
  assert.equal(opened(), streams);
  assert.ok(existsSync(drawn), "frames survive a pause");
  const shown = seen.length;
  view.write("VIEW 528 60\n");
  await until(() => opened() > streams && seen.length > shown);
  // The emulator ends its screenshot stream: the helper restarts it and the
  // view stays connected instead of reconnecting.
  const restarts = opened();
  const before2 = seen.length;
  screenshots.end();
  await until(() => opened() > restarts && seen.length > before2);
  assert.ok(!view.destroyed && child.exitCode === null);
  const direct = connect();
  const data = [];
  direct.on("data", (bytes) => data.push(bytes));
  direct.write("GET /stream HTTP/1.1\r\n\r\n");
  await until(() => Buffer.concat(data).includes(png));
  const input = connect();
  input.write("IN");
  input.write('PUT\n{"t":"touch","x":5,"y":7,"p":1}\n');
  const touches = () => calls.filter(([method]) => method === "sendTouch");
  await until(() => touches().length === 1);
  input.end();
  await until(() => touches().length === 2);
  assert.deepEqual(touches().map(([, bytes]) => bytes.at(-1)), [1, 0]);
});
