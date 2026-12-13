// Serves an Android emulator's screen as a multipart stream of PNGs, the shape
// serve-sim's MJPEG has, so the mod reads both the same way.
// usage: node android-stream.mjs <console port, e.g. 5554> <listen port> <width>
//
// Frames come from the emulator's gRPC streamScreenshot, which pushes a frame
// whenever the screen changes (~36 fps at 540 wide, against ~6 fps for adb
// screencap). One gRPC stream feeds every viewer; the helper exits a few
// seconds after the last one leaves, or when the emulator goes away.
//
// Input goes the same way: a connection that starts with "INPUT\n" sends one JSON
// command per line, and each becomes a gRPC call on the emulator's own connection
// (~0.3 ms) instead of an `adb shell input` process (~16 ms). Points are in the
// native portrait panel's pixels; the emulator turns them for a rotated device.
//   {"t":"touch","x":540,"y":1200,"p":1}   p 1 = down or move, 0 = up
//   {"t":"key","e":0,"k":4}                e 0 = down, 1 = up; k a USB HID usage
//   {"t":"scroll","x0":..,"y0":..,"x1":..,"y1":..,"w":1080,"h":2400}
import { messages, screenshot, send } from "./frames.mjs";
import { openCapture, requestFormat, varint } from "./capture.mjs";
import { ramFrames, shown } from "./ram-frames.mjs";
import { isAbsolute, join } from "node:path";
import net from "node:net";
import http2 from "node:http2";
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";

const [, , consolePort, listenPort, width = "540"] = process.argv;
const IDLE_MS = 3000;

// The emulator advertises its gRPC port and token in a discovery file per instance.
function discover() {
  const dirs = [
    `${homedir()}/Library/Caches/TemporaryItems/avd/running`,
    process.env.XDG_RUNTIME_DIR && `${process.env.XDG_RUNTIME_DIR}/avd/running`,
    `/run/user/${userInfo().uid}/avd/running`,
    `${tmpdir()}/avd/running`,
    process.env.LOCALAPPDATA && `${process.env.LOCALAPPDATA}/Temp/avd/running`,
    `${tmpdir()}/android-${userInfo().username}/avd/running`,
  ].filter(Boolean);
  const files = dirs.flatMap((dir) => {
    try { return readdirSync(dir).filter((f) => f.endsWith(".ini")).map((f) => `${dir}/${f}`); } catch { return []; }
  });
  for (const file of files) {
    let ini;
    try { ini = readFileSync(file, "utf8"); } catch { continue; }
    const get = (k) => new RegExp(`^${k}=(.*)$`, "m").exec(ini)?.[1];
    if (get("port.serial") === consolePort) return { port: get("grpc.port"), token: get("grpc.token") };
  }
  throw new Error(`no running emulator on console port ${consolePort}`);
}

// Every Herdr home on this machine can view the same emulator through this
// one helper (two Herdr installs, a test sandbox): each home gets its own ring
// of frame slots, linked into its own screen mod folder. A view names its home
// in the request; only a folder that already holds the screen mod's mod.json
// receives links.
const viewers = new Set();
const rings = new Map();
function screenFolder(request) {
  const match = /^GET \/ram\/([^ ?]+) /.exec(request);
  if (!match) return null;
  let home;
  try { home = decodeURIComponent(match[1]); } catch { return null; }
  if (!isAbsolute(home)) return null;
  const folder = join(home, "mods", "herdr-simulator-screen");
  if (!existsSync(join(folder, "mod.json"))) return null;
  try { return { key: realpathSync(folder), folder }; } catch { return null; }
}
function broadcast(frame, ring) {
  for (const socket of viewers) if (socket.ring === ring) send(socket, frame);
}
function disableRam(ring, error) {
  console.warn("Using PNG stream:", error.message);
  ring.ram?.close();
  ring.ram = null;
  // Try shared frames again for the next view from this home.
  setTimeout(() => { if (!ring.ram) ring.attempted = false; }, 5000).unref();
  for (const socket of viewers) {
    if (socket.ring !== ring) continue;
    socket.ring = null;
    if (last && !last.raw) send(socket, last);
  }
  if (viewers.size) configureCapture();
}
function subscribe(socket, screen) {
  let ring = null;
  if (screen) {
    ring = rings.get(screen.key);
    if (!ring) rings.set(screen.key, ring = { key: screen.key, ram: null, attempted: false });
    if (!ring.attempted) {
      ring.attempted = true;
      try {
        const own = ring;
        ring.ram = ramFrames(consolePort, (frame) => broadcast(frame, own), (error) => disableRam(own, error), screen.folder);
        if (ring.ram && last) ring.ram.offer(last);
      } catch (error) { disableRam(ring, error); }
    }
    if (!ring.ram) ring = null;
  }
  socket.ring = ring;
  viewers.add(socket);
  configureCapture();
  const frame = ring ? ring.ram.last : last;
  if (frame) send(socket, frame);
}
function release(socket) {
  const ring = socket.ring;
  ring?.ram?.drop(socket);
  if (!ring || [...viewers].some((viewer) => viewer.ring === ring)) return;
  ring.ram?.close();
  rings.delete(ring.key);
}
process.on("exit", () => {
  stream?.capture?.close();
  for (const ring of rings.values()) ring.ram?.close();
});
process.once("SIGTERM", () => process.exit(0));
process.once("SIGINT", () => process.exit(0));
// The emulator only sends a frame when the screen changes, so a new viewer starts from the last one.
let last = null;
let idle = null;
const stopSoon = () => { idle ??= setTimeout(() => process.exit(0), IDLE_MS); };

const { port, token } = discover();
const grpc = http2.connect(`http://127.0.0.1:${port}`);
grpc.on("error", () => process.exit(1));
// One capture per emulator. Size for the largest active viewer and stop
// capture entirely when the last viewer leaves, even during the idle grace.
let stream;
let rawUnavailable = false;
// Times the capture failed recently. The emulator can end a screenshot stream
// on its own; restarting it keeps every view connected. Repeated failures mean
// the emulator is gone, and the helper exits.
const failures = [];
// HERDR_SIMULATOR_DEBUG=1 prints raw capture health once a second.
if (process.env.HERDR_SIMULATOR_DEBUG) {
  setInterval(() => {
    const stats = stream?.capture?.stats;
    if (stats) console.error(JSON.stringify({ box: stream.box, ...stats }));
  }, 1000).unref();
}
function stopCapture() {
  const old = stream;
  stream = null;
  last = null;
  if (!old) return;
  clearTimeout(old.timeout);
  old.call.close();
  old.capture?.close();
}

function configureCapture() {
  // A view that is hidden asks for 0 fps: it keeps its connection, and with
  // it the frame slots and the last picture, but costs no capture.
  const clients = [...viewers].filter((socket) => socket.fps > 0);
  if (!clients.length) return stopCapture();
  for (const ring of rings.values()) {
    const fps = clients.filter((socket) => socket.ring === ring).map((socket) => socket.fps);
    if (fps.length) ring.ram?.setRate(Math.max(...fps));
  }
  const box = Math.round(Math.max(...clients.map((s) => s.width)) * 20 / 9);
  const wantRaw = !rawUnavailable && clients.every((s) => s.ring);
  if (stream?.box === box && !!stream.capture === wantRaw) return;
  stopCapture();
  let capture;
  if (wantRaw) {
    try { capture = openCapture(box); } catch {}
    if (!capture) rawUnavailable = true;
  }
  const format = requestFormat(box, capture?.url);
  const call = grpc.request({
    ":method": "POST",
    ":path": "/android.emulation.control.EmulatorController/streamScreenshot",
    "content-type": "application/grpc",
    te: "trailers",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  });
  stream = { call, box, capture };
  function failed() {
    if (stream?.call !== call) return;
    if (capture) rawUnavailable = true;
    const now = Date.now();
    failures.push(now);
    while (failures[0] < now - 10000) failures.shift();
    if (failures.length > 4) process.exit(1);
    console.warn(`Capture ${capture ? "raw" : "png"} stream ended; restarting`);
    stopCapture();
    setTimeout(configureCapture, 250 * failures.length);
  }
  stream.timeout = setTimeout(failed, capture ? 2000 : 8000);
  call.on("error", failed);
  call.on("close", failed);
  call.on("data", messages((message) => {
    if (stream?.call !== call) return;
    const info = screenshot(message);
    const { width, height, turned, timestamp } = info;
    if (capture && info.png?.length) return failed();
    if (capture && (!width || !height)) return;
    const png = capture ? capture.snapshot(width, height, last?.png, ...[...rings.values()].map((ring) => ring.ram?.pending)) : info.png;
    if (!png?.length) return;
    clearTimeout(stream.timeout);
    if (last?.turned === turned && last.png.equals(png)) return;
    const rotation = turned == null ? "" : `X-Rotation: ${turned}\r\n`;
    const stats = timestamp ? `X-Capture: ${timestamp} png\r\n` : "";
    const header = `--frame\r\nContent-Type: image/png\r\n${rotation}${stats}Content-Length: ${png.length}\r\n\r\n`;
    last = { png, header, turned, width, height, timestamp, raw: !!capture };
    for (const ring of rings.values()) ring.ram?.offer(last);
    if (!capture) broadcast(last, null);
  }));
  const prefix = Buffer.alloc(5);
  prefix.writeUInt32BE(format.length, 1);
  call.end(Buffer.concat([prefix, format]));
}

// One unary gRPC call to the emulator. Resolves when it answers; input never waits
// on the answer's contents.
function unary(method, msg) {
  return new Promise((resolve) => {
    const head = Buffer.alloc(5);
    head.writeUInt32BE(msg.length, 1);
    const req = grpc.request({
      ":method": "POST",
      ":path": `/android.emulation.control.EmulatorController/${method}`,
      "content-type": "application/grpc",
      te: "trailers",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    });
    req.on("data", () => {});
    req.on("end", resolve);
    req.on("error", resolve);
    req.end(Buffer.concat([head, Buffer.from(msg)]));
  });
}

const field = (number, value) => [number << 3, ...varint(Math.max(0, Math.round(value)) >>> 0)];
const nested = (number, bytes) => [(number << 3) | 2, ...varint(bytes.length), ...bytes];
// TouchEvent { touches: [Touch { x, y, identifier, pressure }] }; pressure 0 lifts it.
const touch = (x, y, down) => unary("sendTouch", nested(1, [...field(1, x), ...field(2, y), ...field(3, 0), ...field(4, down ? 1 : 0)]));
// KeyboardEvent { codeType: Usb, eventType, keyCode }. Usb codes carry the keyboard page.
const key = (up, usage) => unary("sendKey", [...field(1, 0), ...field(2, up ? 1 : 0), ...field(3, 0x070000 | usage)]);

// Commands run one at a time, in order. A move waiting behind another is replaced by
// the newer one, so a fast drag never falls behind the pointer.
const queue = [];
let running = false;
function enqueue(command) {
  const lastQueued = queue[queue.length - 1];
  if (command.move && lastQueued?.move) queue[queue.length - 1] = command;
  else queue.push(command);
  if (!running) drain();
}
async function drain() {
  running = true;
  while (queue.length) await queue.shift().run();
  running = false;
}

// A wheel has no touch of its own: each wheel step drags one finger, which lifts
// after a short pause, so the app scrolls (and flings) as under a finger.
const SCROLL_IDLE_MS = 100;
let scrolling = null;
const clampTo = (v, max) => Math.min(max - 1, Math.max(0, v));
function scroll(c) {
  if (!scrolling) {
    scrolling = { x: c.x0, y: c.y0, timer: null };
    const { x, y } = scrolling;
    enqueue({ run: () => touch(x, y, true) });
  }
  scrolling.x = clampTo(scrolling.x + (c.x1 - c.x0), c.w);
  scrolling.y = clampTo(scrolling.y + (c.y1 - c.y0), c.h);
  const { x, y } = scrolling;
  enqueue({ move: true, run: () => touch(x, y, true) });
  clearTimeout(scrolling.timer);
  scrolling.timer = setTimeout(endScroll, SCROLL_IDLE_MS);
}

function endScroll() {
  if (!scrolling) return;
  clearTimeout(scrolling.timer);
  const end = scrolling;
  scrolling = null;
  enqueue({ run: () => touch(end.x, end.y, false) });
}

function command(c) {
  if (c.t === "touch") endScroll();
  if (c.t === "touch") enqueue({ move: c.p === 1 && c.moving, run: () => touch(c.x, c.y, c.p === 1) });
  else if (c.t === "key") enqueue({ run: () => key(c.e === 1, c.k) });
  else if (c.t === "scroll") scroll(c);
}

function takeInput(socket, rest) {
  let pending = rest;
  let held = null;
  const keys = new Set();
  socket.on("close", () => {
    if (held) command({ ...held, p: 0, moving: false });
    for (const k of keys) command({ t: "key", k, e: 1 });
  });
  const lines = (chunk) => {
    pending += chunk;
    if (pending.length > 65536) return socket.destroy();
    let at;
    while ((at = pending.indexOf("\n")) !== -1) {
      const line = pending.slice(0, at);
      pending = pending.slice(at + 1);
      try {
        if (!line) continue;
        const event = JSON.parse(line);
        if (event.t === "touch") held = event.p ? event : null;
        if (event.t === "key") event.e ? keys.delete(event.k) : keys.add(event.k);
        command(event);
      } catch {}
    }
  };
  socket.setEncoding("utf8");
  socket.on("data", lines);
  lines("");
}

// Raw sockets, not node:http: http's chunked transfer encoding puts chunk sizes
// between the bytes, and the mod reads the multipart body as it comes.
const HEAD = "HTTP/1.1 200 OK\r\nContent-Type: multipart/x-mixed-replace; boundary=frame\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n";
net.createServer((socket) => {
  socket.setNoDelay(true);
  socket.on("error", () => socket.destroy());
  // Answer once the request has arrived: an input connection names itself, anything
  // else is a viewer and gets the frames.
  let initial = "";
  socket.setEncoding("utf8");
  socket.on("data", function identify(chunk) {
    initial += chunk;
    if (initial.length > 8192) return socket.destroy();
    const input = initial.startsWith("INPUT\n");
    if (!input && !initial.includes("\r\n\r\n")) return;
    socket.off("data", identify);
    if (input) return takeInput(socket, initial.slice(6));
    const requested = Number(/X-Width: (\d+)/i.exec(initial)?.[1] || width);
    socket.width = Math.max(240, Math.min(720, requested || 540));
    socket.fps = 60;
    let pending = "";
    socket.on("data", (chunk) => {
      pending += chunk;
      if (pending.length > 1024) return socket.destroy();
      const lines = pending.split("\n");
      pending = lines.pop();
      for (const line of lines) {
        const seqs = shown(line);
        if (seqs) {
          socket.ring?.ram?.hold(socket, seqs);
          continue;
        }
        const match = /^VIEW (\d{3}) (0|24|60)$/.exec(line);
        if (!match) continue;
        socket.width = Math.max(240, Math.min(720, Number(match[1])));
        socket.fps = Number(match[2]);
        if (!socket.fps) socket.ring?.ram?.pause(socket);
        configureCapture();
      }
    });
    socket.write(HEAD);
    subscribe(socket, screenFolder(initial));
    clearTimeout(idle);
    idle = null;
  });
  socket.on("close", () => {
    if (!viewers.delete(socket)) return;
    release(socket);
    configureCapture();
    if (!viewers.size) stopSoon();
  });
}).listen(Number(listenPort), "127.0.0.1", function ready() {
  process.send?.(this.address().port);
  stopSoon();
});
