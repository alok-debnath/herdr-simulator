import { exec } from "herdr";
import net from "net";
import { InputQueue } from "./input-queue.js";

import { tools } from "./tools.js";

const adb = (bin, serial, args) => exec(bin, ["-s", serial, ...args], { timeout: 7000 });
export const listEmulators = () => tools("list");
export const bootAndroid = (device) => tools("boot", device.avd);
export async function stopAndroid(device) {
  const serial = device.instance ? device.serial : await tools("serial", device.avd);
  if (serial) await adb(device.adb, serial, ["emu", "kill"]);
}

// USB HID keyboard usages (what the key handler produces) -> Android key codes.
const KEYCODES = {
  40: 66, 41: 111, 42: 67, 43: 61, 44: 62, 45: 69, 46: 70, 47: 71, 48: 72, 49: 73, 51: 74, 52: 75, 53: 68,
  54: 55, 55: 56, 56: 76, 74: 122, 75: 92, 76: 112, 77: 123, 78: 93, 79: 22, 80: 21, 81: 20, 82: 19,
};
for (let u = 4; u <= 29; u++) KEYCODES[u] = u + 25;
for (let u = 30; u <= 38; u++) KEYCODES[u] = u - 22;
KEYCODES[39] = 7;
const SHIFT = 225;
const MODIFIERS = new Set([224, 225, 226, 227]);
const BUTTONS = { back: 4, home: 3, lock: 26 };
const VOLUME = { 233: 24, 234: 25 };

// ADB can see an emulator well before Android's window manager is ready.
// Keep the same loading view and poll just the display, without restarting
// the stream helper or enumerating all devices on every attempt.
export async function waitForDisplay(read, pause, active, now = Date.now) {
  const start = now();
  while (active()) {
    const output = await read();
    if (!active()) return null;
    const match = /(\d+)\s*x\s*(\d+)/i.exec(output);
    if (match && Number(match[1]) && Number(match[2])) {
      return { width: Number(match[1]), height: Number(match[2]) };
    }
    const elapsed = now() - start;
    if (elapsed >= 45000) throw new Error("Android hasn’t finished starting. Check the emulator or try again.");
    await pause(elapsed < 3000 ? 250 : 1000);
  }
  return null;
}

export async function startAndroid(device, pause, active, width) {
  let serial = device.serial;
  const size = await waitForDisplay(async () => {
    if (!serial && !device.instance) serial = await tools("serial", device.avd);
    if (!serial) return "";
    const result = await adb(device.adb, serial, ["shell", "wm", "size"]);
    if (result.code !== 0) {
      serial = null;
      return "";
    }
    return result.stdout;
  }, pause, active);
  if (!size) return null;
  const [port] = await Promise.all([
    tools("stream", serial, String(width)),
    adb(device.adb, serial, ["shell", "settings", "put", "system", "accelerometer_rotation", "1"]),
  ]);
  const input = new AdbInput(serial, size, device.adb);
  await Promise.all([input.orient(), input.connect(port)]);
  return { device, serial, size, input, host: "127.0.0.1", port, path: "/stream" };
}

// Native (portrait panel) point -> the display's own coordinates at rotation r, which
// is what `input` takes; and back. Android's convention: ROTATION_90 is (y, W - x).
function toDisplay([x, y], r, W, H) {
  return [[x, y], [y, W - x], [W - x, H - y], [H - y, x]][r];
}
function fromDisplay([x, y], r, W, H) {
  return [[x, y], [W - y, x], [W - x, H - y], [y, H - x]][r];
}

// The same surface as serve-sim's Input, over `adb shell input`. Points are 0..1.
export class AdbInput {
  constructor(serial, size, bin) {
    this.bin = bin;
    this.serial = serial;
    this.size = size;
    this.queue = Promise.resolve();
    this.move = null;
    this.held = new Set();
    // `turned`: how the emulator is held (the frames come this way up). `display`: how the
    // app on screen is drawn, which differs when it locks its orientation.
    this.turned = 0;
    this.display = 0;
  }

  // The media volume, which the volume keys change: { level, max }, or null.
  async volume() {
    const r = await adb(this.bin, this.serial, ["shell", "cmd", "media_session", "volume", "--stream", "3", "--get"]);
    const m = /volume is (\d+) in range \[\d+\.\.(\d+)\]/.exec(r.stdout);
    return m ? { level: Number(m[1]), max: Number(m[2]) } : null;
  }

  // Reads both rotations. Cheap (one dumpsys section), so it runs after every gesture.
  async orient() {
    const r = await adb(this.bin, this.serial, ["shell", "dumpsys window displays | grep -oE 'mCurrentRotation=ROTATION_[0-9]+|mProposedRotation=-?[0-9]+'"]);
    const display = /ROTATION_(\d+)/.exec(r.stdout);
    const proposed = /mProposedRotation=(-?\d+)/.exec(r.stdout);
    if (display) this.display = Number(display[1]) / 90;
    // No sensor reading yet: the emulator is held the way the display is drawn.
    if (!this.frameRotation || !this.socket) this.turned = proposed && Number(proposed[1]) >= 0 ? Number(proposed[1]) : this.display;
  }

  showFrame(turned, changedAspect) {
    this.frameRotation = Number.isInteger(turned) && turned >= 0 && turned <= 3;
    if (this.frameRotation && this.socket) this.turned = turned;
    else if (changedAspect) this.run(() => this.orient());
  }

  // Commands run one at a time, in order. Input is fire-and-forget, so a failure is logged.
  run(command) {
    this.queue = this.queue.then(command).catch((e) => console.log(`adb input: ${e.message ?? e}`));
    return this.queue;
  }

  shell(args) {
    return this.run(() => adb(this.bin, this.serial, ["shell", ...args]));
  }

  // Touch, keys and the wheel go to the frame helper, which hands them to the emulator
  // over gRPC (~0.3 ms each). Without it they fall back to `adb shell input` (~16 ms).
  async connect(port) {
    try {
      this.socket = await net.connect("127.0.0.1", port);
      await this.socket.write("INPUT\n");
    } catch {
      this.socket = null;
    }
    this.outbox = new InputQueue(
      async (event) => this.socket?.write(JSON.stringify(event) + "\n"),
      () => { this.socket?.close(); this.socket = null; },
    );
  }

  // Writes go out in order; a failed write drops to the adb path from then on.
  send(command) {
    if (!this.socket) return false;
    this.outbox.send(command, !!command.moving);
    return true;
  }

  // A point on the frame -> the native portrait panel, which is what the emulator's
  // own input takes: it turns points itself for a rotated device.
  panel(p) {
    const { width: W, height: H } = this.size;
    const odd = this.turned % 2 === 1;
    const frame = [p.x * ((odd ? H : W) - 1), p.y * ((odd ? W : H) - 1)];
    const [x, y] = fromDisplay(frame, this.turned, W - 1, H - 1);
    return { x: Math.round(x), y: Math.round(y) };
  }

  // A point on the frame -> the panel -> the display's coordinates, for `adb shell input`.
  px(p) {
    const { width: W, height: H } = this.size;
    const odd = this.turned % 2 === 1;
    const frame = [p.x * ((odd ? H : W) - 1), p.y * ((odd ? W : H) - 1)];
    const [x, y] = toDisplay(fromDisplay(frame, this.turned, W - 1, H - 1), this.display, W - 1, H - 1);
    return [String(Math.round(x)), String(Math.round(y))];
  }

  // Moves that pile up behind a slow command collapse into the latest one.
  touch(type, p) {
    const { x, y } = this.panel(p);
    if (this.send({ t: "touch", x, y, p: type === "end" ? 0 : 1, moving: type === "move" })) return;
    if (type === "move") {
      const queued = this.move != null;
      this.move = p;
      if (queued) return this.queue;
      return this.run(() => {
        const at = this.move;
        this.move = null;
        return at && adb(this.bin, this.serial, ["shell", "input", "motionevent", "MOVE", ...this.px(at)]);
      });
    }
    this.move = null;
    const sent = this.shell(["input", "motionevent", type === "begin" ? "DOWN" : "UP", ...this.px(p)]);
    // A tap can open an app that draws another way up.
    if (type === "end") this.run(() => this.orient());
    return sent;
  }

  // Every key goes as its USB usage, modifiers included, so Shift, Ctrl and Alt
  // combinations reach the device as typed.
  key(type, usage) {
    if (this.send({ t: "key", e: type === "down" ? 0 : 1, k: usage })) return;
    if (MODIFIERS.has(usage)) return type === "down" ? this.held.add(usage) : this.held.delete(usage);
    const code = KEYCODES[usage];
    if (type !== "down" || code == null) return;
    return this.held.has(SHIFT)
      ? this.shell(["input", "keycombination", "59", String(code)])
      : this.shell(["input", "keyevent", String(code)]);
  }

  button(name) {
    return BUTTONS[name] != null && this.shell(["input", "keyevent", String(BUTTONS[name])]);
  }

  hid(_page, usage) {
    return VOLUME[usage] != null && this.shell(["input", "keyevent", String(VOLUME[usage])]);
  }

  // dx, dy: a fraction of the screen; positive scrolls toward what is below / right.
  scroll(dx, dy, p) {
    const to = { x: clamp01(p.x - dx), y: clamp01(p.y - dy) };
    const from = this.panel(p);
    const end = this.panel(to);
    if (this.send({ t: "scroll", x0: from.x, y0: from.y, x1: end.x, y1: end.y, w: this.size.width, h: this.size.height })) return;
    return this.shell(["input", "swipe", ...this.px(p), ...this.px(to), "120"]);
  }

  // Turns the emulator itself, as turning the phone in your hand: the frames come the
  // new way up, and apps that allow it rotate with it. Then the rotations are read again
  // once Android has caught up.
  // Each `emu rotate` turns it a quarter the same way (0, 3, 2, 1), so a press goes from
  // portrait to landscape, and from any other way up straight back to portrait.
  rotate() {
    return this.run(async () => {
      await this.orient();
      const steps = this.turned === 0 ? 1 : this.turned;
      for (let i = 0; i < steps; i++) await adb(this.bin, this.serial, ["emu", "rotate"]);
      await adb(this.bin, this.serial, ["shell", "settings put system accelerometer_rotation 1; sleep 0.8"]);
      await this.orient();
    });
  }

  close() {
    this.socket?.close();
    this.socket = null;
  }
}

const clamp01 = (v) => Math.min(1, Math.max(0, v));
