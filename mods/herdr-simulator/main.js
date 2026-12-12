import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, theme, appHome, shared, setShared, nextCommand, props, layout, window } from "herdr";
import * as host from "herdr";
import net from "net";
import { writeFile } from "fs/promises";
import { serveSim, startHelper, keyUsages, touchEdge } from "./serve-sim.js";
import { SDK, startAndroid, serialOf } from "./android.js";

// Frames (serve-sim's MJPEG on iOS, android-stream.mjs's PNGs on Android) go to another mod's folder. Herdr refreshes
// images under mods/ when they change, but a write inside this mod's own
// folder would reload this mod. A changed image keeps its old picture for
// ~100 ms, then reloads, blank meanwhile. So frames rotate through a ring of
// files stacked under the one on show, and each moves to the top once it has
// reloaded; restacking images costs nothing.
// Each view (the panel, each pane) needs its own files, or one overwrites the
// frame another has on show. A layout block names its view in props; a pane
// can't learn its own id, so it takes the lowest free pane-N. Slots are reused
// rather than made unique because Herdr never evicts an image path it loaded.
const RING = 9;
const frameFiles = (set) => Array.from({ length: RING }, (_, i) => `mods/herdr-simulator-screen/${set}-${i}.jpg`);
const RELOAD_MS = 100;
// Up to 50 fps, as smooth as a swipe needs; each file in the ring holds a decoded
// full-size frame (~12 MB). Writes catch up by at most one FRAME_MS, so a file
// is rewritten (RING - 1) * FRAME_MS after its last write at the soonest, well
// after it stopped being on show.
const FRAME_MS = 20;
// The device each view shows, by view, and the last one picked anywhere. A
// view with no choice of its own keeps the one last picked when it opened, so
// a pick in another view doesn't move it; else it shows the first booted one.
const CHOICES = "herdr-simulator.devices";
const LAST_PICKED = "herdr-simulator.device";
// Slots taken by open panes. globalThis is shared by every copy and starts
// empty when Herdr does.
const panes = (globalThis.__herdrSimulatorPanes ??= new Set());
// Herdr builds with setImage (herdrdev/herdr-app#1323) take a frame's bytes straight
// from memory: no file, no watcher delay, no ring. Older builds use the file ring.
const setImage = typeof host.setImage === "function" ? host.setImage : null;
const livePath = (view) => `mods/herdr-simulator/live-${view}`;

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

function claimPaneSlot() {
  for (let i = 1; ; i++) {
    if (!panes.has(`pane-${i}`)) {
      panes.add(`pane-${i}`);
      return `pane-${i}`;
    }
  }
}
// One 32px row (device picker and buttons) over the phone, with thin padding and bezel,
// so the screen gets as much of the panel as it can.
const ROW = 32;
const TOOLBAR = 28;
const BEZEL = 5;
const PAD = 8;
const GAP = 8;
const ICONS = "mods/herdr-simulator/icons";
// Pixels per line, for a wheel that reports lines.
const LINE = 20;
// The HID consumer page, where volume up is 233 and down 234.
const CONSUMER = 12;

const BUTTONS = [
  { id: "back", icon: "back", tip: "Back", press: (input) => input.button("back"), only: "android" },
  { id: "home", icon: "house", tip: "Home", press: (input) => input.button("home") },
  { id: "lock", icon: "lock", tip: "Lock", press: (input) => input.button("lock") },
  // One button for both volume keys: click or scroll up raises, right-click or scroll down lowers.
  { id: "volume", icon: "volume-2", tip: "click or scroll up to raise, right-click or scroll down to lower",
    press: (input) => input.hid(CONSUMER, 233), lower: (input) => input.hid(CONSUMER, 234) },
  { id: "rotate", icon: "rotate-ccw", tip: "Rotate", press: (input) => input.rotate() },
  { id: "keyboard", icon: "keyboard", tip: "Show or hide the software keyboard", press: (input) => input.softwareKeyboard(), only: "ios" },
];

const sleep = (cx, ms) => new Promise((resolve) => cx.timer.after(ms, () => resolve()));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// The pointer as a 0..1 fraction of the element it is over.
function fraction(e) {
  const p = e.local_position;
  const b = e.bounds;
  return p && b?.width > 0 && b.height > 0 ? { x: clamp(p.x / b.width, 0, 1), y: clamp(p.y / b.height, 0, 1) } : null;
}

// com.apple.CoreSimulator.SimRuntime.iOS-27-2 -> "iOS 27.2"
function runtimeLabel(key) {
  const m = /SimRuntime\.iOS-(\d+)-(\d+)/.exec(key);
  return m ? `iOS ${m[1]}.${m[2]}` : null;
}

async function listSimulators() {
  const r = await exec("xcrun", ["simctl", "list", "devices", "available", "-j"]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "xcrun simctl failed");
  return Object.entries(JSON.parse(r.stdout).devices)
    .flatMap(([key, devices]) => {
      const os = runtimeLabel(key);
      return os ? devices.map((d) => ({ platform: "ios", id: d.udid, name: d.name, os, booted: d.state === "Booted" })) : [];
    })
    .sort((a, b) => b.os.localeCompare(a.os, undefined, { numeric: true }) || a.name.localeCompare(b.name));
}

// Prints "host <arch>", "avd <name> <abi> <api level>" per emulator, then
// "on <name>" per running one.
const LIST_AVDS = `${SDK}
[ -x "$sdk/emulator/emulator" ] || exit 0
echo "host $(uname -m)"
for a in $("$sdk/emulator/emulator" -list-avds 2>/dev/null | grep -E '^[A-Za-z0-9._-]+$'); do
  c="$HOME/.android/avd/$a.avd/config.ini"
  echo "avd $a $(sed -n 's|^abi.type=||p' "$c" 2>/dev/null) $(sed -n 's|^image.sysdir.1=system-images/android-\\([0-9]*\\).*|\\1|p' "$c" 2>/dev/null)"
done
for s in $("$sdk/platform-tools/adb" devices 2>/dev/null | awk '/^emulator-/ {print $1}'); do
  echo "on $("$sdk/platform-tools/adb" -s "$s" emu avd name 2>/dev/null | head -1 | tr -d '\\r')"
done`;

async function listEmulators() {
  const r = await exec("sh", ["-c", LIST_AVDS]);
  const lines = r.stdout.split("\n").map((l) => l.trim().split(" "));
  const running = new Set(lines.filter(([kind]) => kind === "on").map(([, name]) => name));
  // The emulator only runs images built for the Mac's own CPU.
  const host = lines.find(([kind]) => kind === "host")?.[1] === "arm64" ? "arm" : "x86";
  return lines.filter(([kind]) => kind === "avd").map(([, name, abi, api]) => ({
    platform: "android", id: `avd:${name}`, avd: name, name: name.replaceAll("_", " "),
    os: api ? `Android API ${api}` : "Android", booted: running.has(name),
    unusable: abi && !abi.startsWith(host) ? `${abi} image, can't run on this machine` : null,
  }));
}

// Grouped in the picker in this order. `start` opens a session: the device, its
// input, and the host, port and path of a multipart stream of its frames.
const PLATFORMS = [
  { id: "android", label: "Android", icon: "android", list: listEmulators,
    boot: (d) => exec("sh", ["-c", `${SDK}; nohup "$sdk/emulator/emulator" -avd "$1" -no-window -no-audio >/dev/null 2>&1 &`, "sh", d.avd]),
    // The emulator's console kill shuts it down cleanly, as closing its window would.
    stop: async (d) => {
      const serial = await serialOf(d.avd);
      if (serial) await exec("sh", ["-c", `${SDK}; exec "$sdk/platform-tools/adb" -s "$1" emu kill`, "sh", serial]);
    },
    start: startAndroid },
  { id: "ios", label: "iOS", icon: "apple", list: listSimulators,
    boot: (d) => exec("xcrun", ["simctl", "boot", d.id]),
    stop: (d) => exec("xcrun", ["simctl", "shutdown", d.id]),
    start: startHelper },
];
const platformOf = (d) => PLATFORMS.find((p) => p.id === d.platform);

async function listDevices() {
  const macos = window()?.platform === "macos";
  return (await Promise.all(PLATFORMS.filter((p) => macos || p.id !== "ios").map((p) => p.list()))).flat();
}

function headerEnd(buf, len) {
  for (let i = 0; i + 3 < len; i++) {
    if (buf[i] === 13 && buf[i + 1] === 10 && buf[i + 2] === 13 && buf[i + 3] === 10) return i;
  }
  return -1;
}

// Width over height, from a PNG's IHDR or a JPEG's start-of-frame.
function imageAspect(bytes) {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) {
    const u32 = (i) => ((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]) >>> 0;
    return u32(16) / u32(20);
  }
  for (let i = 2; i + 9 < bytes.length; ) {
    if (bytes[i] !== 0xff) return null;
    const marker = bytes[i + 1];
    if (marker >= 0xc0 && marker <= 0xc3) {
      return ((bytes[i + 7] << 8) | bytes[i + 8]) / ((bytes[i + 5] << 8) | bytes[i + 6]);
    }
    i += 2 + ((bytes[i + 2] << 8) | bytes[i + 3]);
  }
  return null;
}

export default class Simulator extends View {
  init(_props, cx) {
    // phase: no-device | shutdown | booting | starting | repairing | live | error
    this.phase = { kind: "starting", device: null };
    // The pressed point of the gesture in progress, or null.
    this.touch = null;
    // Held key usage -> the modifier usages pressed with it.
    this.keys = new Map();
    this.devices = [];
    this.picking = false;
    this.booting = new Set();
    // Devices asked to shut down, until the list stops calling them booted.
    this.stopping = new Set();
    this.repairing = null;
    this.view = props()?.frames ?? claimPaneSlot();
    this.frames = frameFiles(this.view);
    this.opened = shared(LAST_PICKED);
    // Indexes into this.frames, bottom to top; the last is on show.
    this.stack = this.frames.map((_, i) => i);
    this.next = 0;
    this.aspect = 1260 / 2736;
    this.size = { width: 360, height: 720 };
    this.focus = cx.focus_handle();
    this.session = null;
    this.socket = null;
    this.closed = false;
    // { level, max } of the device's media volume, when it can be read (Android).
    this.volume = null;
    cx.spawn((cx) => this.run(cx));
    // A static screen may never unblock socket.read when the panel hides.
    cx.timer.every(250, () => {
      if (this.socket && this.hidden()) this.socket.close();
    });
    cx.timer.every(5000, (cx) => { if (this.phase.kind === "live") this.readVolume(cx); });
    cx.spawn(async (cx) => {
      for (;;) {
        if ((await nextCommand()) === "focus") this.focus.focus();
        cx.notify();
      }
    });
  }

  async close() {
    this.closed = true;
    this.wake?.();
    panes.delete(this.view);
    if (setImage) await setImage(livePath(this.view), null).catch(() => {});
    this.socket?.close();
    await this.release();
  }

  async release(kill = false) {
    const session = this.session;
    this.lift(null);
    this.session = null;
    session?.input.close();
    if (session?.device.platform === "ios" && (session.owned || kill)) await serveSim(["--kill", session.device.id]);
  }

  // The device to show: the picked one, else the first booted one.
  target() {
    const picked = shared(CHOICES)?.[this.view] ?? this.opened;
    return this.devices.find((d) => d.id === picked) ?? this.devices.find((d) => d.booted) ?? null;
  }

  set(phase, cx) {
    this.phase = phase;
    if (phase.kind !== "live") {
      this.touch = null;
      this.keys.clear();
    }
    cx.notify();
  }

  async pick(device, cx) {
    this.picking = false;
    setShared(CHOICES, { ...shared(CHOICES), [this.view]: device.id });
    setShared(LAST_PICKED, device.id);
    this.socket?.close();
    this.wake?.();
    if (!device.booted && !this.booting.has(device.id)) {
      this.booting.add(device.id);
      cx.notify();
      await platformOf(device).boot(device);
    }
  }

  // Stop: the stream ends first so nothing restarts it, then the device shuts down.
  // Picking it again boots it.
  async stop(device, cx) {
    if (this.stopping.has(device.id)) return;
    this.stopping.add(device.id);
    this.wake?.();
    this.socket?.close();
    this.set({ kind: "stopping", device }, cx);
    try {
      await this.release(true);
      await platformOf(device).stop(device);
    } catch (e) {
      this.stopping.delete(device.id);
      this.set({ kind: "error", device, message: String(e.message ?? e) }, cx);
    }
  }

  repairInput(device) {
    this.picking = false;
    this.repairing = device.id;
    this.socket?.close();
  }

  // Herdr keeps a copy running once it has shown, so the panel's copy goes on
  // while the panel is closed or on Files or Changes; it stops streaming then.
  // A pane can't tell whether its tab shows, so panes always stream.
  hidden() {
    if (window()?.visible === false) return true;
    if (this.view !== "panel") return false;
    const root = layout();
    const panel = findNode(root, "panel");
    return !panel || panel.hidden || findNode(root, "panel-body")?.active !== "herdr-simulator";
  }

  wait(cx, ms) {
    return new Promise((resolve) => {
      const wake = () => {
        if (this.wake === wake) this.wake = null;
        resolve();
      };
      this.wake = wake;
      cx.timer.after(ms, wake);
    });
  }

  async connect(device, cx) {
    const platform = platformOf(device);
    const android = device.platform === "android";
    const active = () => !this.closed && !this.hidden() && !this.stopping.has(device.id)
      && this.target()?.id === device.id;
    // Automatic retries leave the recovery action in place until a frame arrives.
    if (this.phase.kind !== "error" || this.phase.device?.id !== device.id) {
      this.set({ kind: "starting", device }, cx);
    }
    const session = android
      ? await platform.start(device, (ms) => this.wait(cx, ms), active)
      : await platform.start(device);
    if (android && session && !active()) {
      session.input.close();
      return null;
    }
    return session;
  }

  async run(cx) {
    while (!this.closed) {
      let device = null;
      try {
        if (this.hidden()) {
          this.socket?.close();
          this.paused = true;
          await this.wait(cx, 200);
          continue;
        }
        this.devices = await listDevices();
        device = this.target();
        if (!device) {
          this.set({ kind: "no-device" }, cx);
          await this.wait(cx, 2000);
          continue;
        }
        if (this.stopping.has(device.id)) {
          if (device.booted) {
            this.set({ kind: "stopping", device }, cx);
            await this.wait(cx, 200);
            continue;
          }
          this.stopping.delete(device.id);
        }
        if (!device.booted) {
          this.set({ kind: this.booting.has(device.id) ? "booting" : "shutdown", device }, cx);
          await this.wait(cx, 500);
          continue;
        }
        this.booting.delete(device.id);
        if (this.repairing === device.id) {
          this.repairing = null;
          this.set({ kind: "repairing", device }, cx);
          await serveSim(["repair-input", "-d", device.id]);
          // A running serve-sim keeps the input it opened before the repair.
          await this.release(true);
        }
        if (this.session?.device.id !== device.id || (this.paused && device.platform === "android")) {
          await this.release();
          this.session = await this.connect(device, cx);
          if (!this.session) continue;
        }
        if (this.closed) return this.release();
        this.paused = false;
        this.readVolume(cx);
        await this.stream(cx);
      } catch (e) {
        if (this.closed) return;
        await this.release();
        if (device && (this.stopping.has(device.id) || this.target()?.id !== device.id)) continue;
        this.set({ kind: "error", device, message: String(e.message ?? e) }, cx);
        await this.wait(cx, 2000);
      }
    }
  }

  async stream(cx) {
    const session = this.session;
    const { device, host, port, path } = session;
    const socket = await net.connect(host, port);
    this.socket = socket;
    let buf = new Uint8Array(1 << 20);
    let len = 0;
    // Keep reading while the host writes or decodes. Only one pending
    // frame survives, even if an animation outruns the renderer.
    let latest = null;
    let painting = null;
    let due = 0;
    let failure = null;
    const active = () => !this.closed && !this.paused && this.socket === socket && this.session === session;
    const show = (frame, slot, cx) => {
      if (!active()) return;
      const changed = (frame.aspect > 1) !== (this.aspect > 1);
      if (changed || (frame.turned != null && session.input.turned !== frame.turned)) this.lift(null);
      session.input.showFrame?.(frame.turned, changed);
      this.aspect = frame.aspect;
      if (slot != null) this.stack = [...this.stack.filter((i) => i !== slot), slot];
      this.phase = { kind: "live", device };
      cx.notify();
    };
    const paint = async () => {
      while (latest && active()) {
        if (!setImage && due > Date.now()) await sleep(cx, due - Date.now());
        if (!active()) return;
        const frame = latest;
        latest = null;
        if (setImage) {
          if (await setImage(livePath(this.view), frame.bytes)) show(frame, null, cx);
        } else {
          due = Date.now() + FRAME_MS;
          const slot = this.next;
          this.next = (slot + 1) % RING;
          await writeFile(`${appHome()}/${this.frames[slot]}`, frame.bytes);
          cx.timer.after(RELOAD_MS, (cx) => show(frame, slot, cx));
        }
      }
    };
    const schedule = () => {
      painting = paint().catch((e) => {
        failure = e;
        socket.close();
      }).finally(() => {
        painting = null;
        if (latest && !failure && active()) schedule();
      });
    };
    try {
      await socket.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\n\r\n`);
      for (;;) {
        // A read on a socket closed here (a pick, a repair) ends the stream like EOF.
        const chunk = await socket.read(1 << 19).catch(() => null);
        if (chunk == null || this.closed || this.repairing || this.stopping.has(device.id) || this.target()?.id !== device.id) break;
        if (len + chunk.length > buf.length) {
          const grown = new Uint8Array((len + chunk.length) * 2);
          grown.set(buf.subarray(0, len));
          buf = grown;
        }
        buf.set(chunk, len);
        len += chunk.length;
        for (;;) {
          const head = headerEnd(buf, Math.min(len, 4096));
          if (head < 0) break;
          const header = String.fromCharCode(...buf.subarray(0, head));
          const length = /Content-Length: (\d+)/i.exec(header);
          const start = head + 4;
          const end = length ? start + Number(length[1]) : start;
          if (len < end) break;
          if (length) {
            const bytes = buf.slice(start, end);
            const rotation = /X-Rotation: ([0-3])/i.exec(header);
            latest = { bytes, aspect: imageAspect(bytes) ?? this.aspect, turned: rotation ? Number(rotation[1]) : null };
          }
          buf.copyWithin(0, end, len);
          len -= end;
        }
        if (latest && !painting) schedule();
      }
    } finally {
      socket.close();
      this.socket = null;
      await painting;
    }
    if (failure) throw failure;
  }

  async readVolume(cx) {
    const read = await this.session?.input.volume?.().catch(() => null);
    const next = read ?? null;
    if (next?.level === this.volume?.level && next?.max === this.volume?.max) return;
    this.volume = next;
    cx.notify();
  }

  // Muted, low, mid or high, as the speaker icon shows it.
  volumeIcon() {
    const v = this.volume;
    if (!v || !v.max) return "volume-2";
    if (v.level === 0) return "volume-x";
    return v.level <= v.max / 3 ? "volume" : v.level <= (2 * v.max) / 3 ? "volume-1" : "volume-2";
  }

  volumeTip(tip) {
    const v = this.volume;
    return v ? `Volume ${v.level === 0 ? "muted" : `${v.level}/${v.max}`}: ${tip}` : `Volume: ${tip}`;
  }

  lift(p) {
    const touch = this.touch;
    if (!touch) return;
    this.touch = null;
    this.session?.input.touch("end", p ?? touch, touch.edge);
  }

  keyDown(e, cx) {
    if (this.picking && e.key === "escape") {
      this.picking = false;
      cx.stop_propagation();
      cx.notify();
      return;
    }
    const input = this.session?.input;
    const k = input && keyUsages(e);
    if (!k) return;
    cx.stop_propagation();
    // A held key repeats here; iOS repeats it on its own.
    if (this.keys.has(k.usage)) return;
    this.keys.set(k.usage, k.modifiers);
    for (const m of k.modifiers) input.key("down", m);
    input.key("down", k.usage);
  }

  keyUp(e, cx) {
    const input = this.session?.input;
    const k = input && keyUsages(e);
    const modifiers = k && this.keys.get(k.usage);
    if (!modifiers) return;
    cx.stop_propagation();
    this.keys.delete(k.usage);
    input.key("up", k.usage);
    for (const m of [...modifiers].reverse()) input.key("up", m);
  }

  note() {
    const p = this.phase;
    switch (p.kind) {
      case "live": return null;
      case "starting":
      case "booting": return p.device ? `Starting ${p.device.name}…` : "Starting simulator…";
      case "repairing": return `Repairing input on ${p.device.name}. SpringBoard restarts and apps close.`;
      case "stopping": return `Stopping ${p.device.name}…`;
      case "shutdown": return `${p.device.name} is off.`;
      case "no-device": return this.devices.length ? "Choose a simulator" : "No devices found";
      case "error": return p.message;
    }
  }

  placeholder(t, note, w, h, radius) {
    const { kind, device } = this.phase;
    const loading = kind === "starting" || kind === "booting";
    const action = kind === "shutdown" ? "Start device" : kind === "error" ? "Retry now" :
      kind === "no-device" ? "Choose device" : null;
    return v_flex().w(w).h(h).rounded(radius).bg(t.surface).items_center().justify_center().gap(10).p(12)
      .child(svg(`${ICONS}/${device ? platformOf(device).icon : "smartphone"}.svg`).size(24).text_color(t.muted))
      .child(div().text_center().text_size(13).text_color(kind === "error" ? t.ansi1 : t.foreground).child(note))
      .when(loading, (el) => el.child(div().text_size(11).text_color(t.muted).text_center()
        .child("The screen will appear automatically.")))
      .when(action, (el) => el.child(div().id("sim-action").rounded(7).px(12).py(7).bg(t.selected)
        .text_size(12).text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (kind === "shutdown") cx.spawn((cx) => this.pick(device, cx));
          else if (kind === "error") {
            this.set({ kind: "starting", device }, cx);
            this.wake?.();
          }
          else this.picking = true;
          cx.notify();
        }).child(action)));
  }

  selector(t) {
    const device = this.phase.device ?? this.target();
    const status = this.phase.kind === "live" ? t.ansi2 : this.phase.kind === "error" ? t.blocked : t.dim;
    return h_flex().id("simulator-select").flex_1().min_w(0).h(ROW).px(8).gap(6).items_center().rounded(8)
      .border(1).border_color(t.border).bg(t.surface).cursor_pointer()
      .hover((el) => el.border_color(t.input))
      .on_click((_e, cx) => {
        this.picking = !this.picking;
        cx.notify();
        if (this.picking) cx.spawn(async (cx) => { this.devices = await listDevices(); cx.notify(); });
      })
      .tooltip(device ? `${device.name} · ${device.os} · ${this.phase.kind}` : "Select device")
      .child(div().size(7).rounded(4).flex_none().bg(status))
      .child(div().flex_1().min_w(0).truncate().text_center().text_size(13).text_color(device ? t.foreground : t.muted)
        .child(device ? (this.size.width < 420 ? device.name : `${device.name} · ${device.os}`) : "Devices"))
      .child(svg(`${ICONS}/chevrons-up-down.svg`).size(14).flex_none().text_color(t.dim));
  }

  menu(t) {
    const target = this.target();
    const groups = PLATFORMS
      .map((p) => ({ platform: p, devices: this.devices.filter((d) => d.platform === p.id) }))
      .filter((g) => g.devices.length);
    const rows = groups.flatMap(({ platform, devices }) => [
      div().px(10).pt(8).pb(4).text_size(11).text_color(t.dim).child(platform.label),
      ...devices.map((d) => h_flex().id(`device-${d.id}`).mx(4).px(8).py(6).gap(10).items_start().rounded(6).cursor_pointer()
        .when(d.id === target?.id, (el) => el.bg(t.selected))
        .when(d.unusable, (el) => el.opacity(0.5).cursor_default())
        .when(!d.unusable, (el) => el.hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { cx.spawn((cx) => this.pick(d, cx)); cx.notify(); }))
        .child(svg(`${ICONS}/${platform.icon}.svg`).size(15).mt(2).flex_none().text_color(t.muted))
        .child(v_flex().flex_1().min_w(0)
          .child(h_flex().gap(6).items_center()
            .child(div().truncate().text_size(13).text_color(t.foreground).child(d.name))
            .when(d.booted, (el) => el.child(div().w(7).h(7).flex_none().rounded(4).bg(t.ansi2)))
            .when(this.booting.has(d.id), (el) => el.child(div().text_size(11).text_color(t.dim).child("booting"))))
          .child(div().text_size(11).text_color(t.dim).child(d.unusable ? `${d.os} · ${d.unusable}` : d.os)))
        .when(d.id === target?.id, (el) => el.child(svg(`${ICONS}/check.svg`).size(14).mt(2).flex_none().text_color(t.foreground)))),
    ]);
    if (target?.platform === "android" && this.phase.kind === "live") {
      rows.push(div().h(1).mx(8).my(4).bg(t.border),
        h_flex().id("reconnect").mx(4).px(8).py(8).gap(8).items_center().rounded(6).cursor_pointer()
          .hover((el) => el.bg(t.hover)).tooltip("Refresh the display and touch coordinates without restarting Android")
          .on_click((_e, cx) => {
            this.picking = false;
            this.lift(null);
            this.paused = true;
            this.set({ kind: "starting", device: target }, cx);
            this.socket?.close();
          })
          .child(svg(`${ICONS}/rotate-ccw.svg`).size(14).text_color(t.muted))
          .child(div().text_size(13).text_color(t.foreground).child("Reconnect display")));
    }
    const repair = target?.booted && target.platform === "ios" && [
      div().h(1).mx(4).my(4).bg(t.border),
      h_flex().id("sim-repair-input").mx(4).px(8).py(6).gap(8).items_center().rounded(6).cursor_pointer()
        .hover((el) => el.bg(t.hover))
        .tooltip("For when taps do nothing: repairs Device Hub input, then restarts serve-sim")
        .on_click((_e, cx) => { this.repairInput(target); cx.notify(); })
        .child(div().flex_1().truncate().text_size(13).text_color(t.foreground).child("Repair input"))
        .child(div().text_size(11).text_color(t.dim).child("restarts SpringBoard")),
    ];
    return v_flex().id("simulator-menu").absolute().top(ROW + PAD + 4).left(PAD).right(PAD).pb(4)
      .max_h(Math.max(80, this.size.height - ROW - PAD * 2 - 4)).overflow_y_scroll()
      .rounded(8).border(1).border_color(t.border).bg(t.popover).shadow_md()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .children(rows.length ? rows : [div().p(10).text_size(12).text_color(t.dim).child("No simulators or emulators. Create one in Android Studio.")])
      .when(repair, (el) => el.children(repair));
  }

  toolbar(t) {
    const live = this.phase.kind === "live";
    const device = this.phase.device;
    const running = device && this.devices.find((d) => d.id === device.id)?.booted && !this.stopping.has(device.id);
    return h_flex().h(ROW).flex_none().items_center().gap(2)
      .child(this.tool(t, "stop", "power", running ? `Stop ${device.name}` : "Stop", Boolean(running), (cx) => {
        cx.spawn((cx) => this.stop(device, cx));
      }, t.ansi1))
      .child(div().w(2).flex_none())
      .child(this.selector(t))
      .child(div().w(2).flex_none())
      .children(BUTTONS.filter((b) => !b.only || b.only === this.phase.device?.platform).map((b) => {
        const press = (key, cx) => {
          const input = this.session?.input;
          if (!input) return;
          cx.spawn(async (cx) => {
            await key(input);
            if (b.lower) await this.readVolume(cx);
          });
        };
        // Volume and Rotate show the device's state: the volume's level, and a phone drawn
        // the way the device is held now, its arrow turning it the other way.
        const landscape = this.aspect > 1;
        const icon = b.lower ? this.volumeIcon() : b.id === "rotate" ? (landscape ? "phone-landscape" : "phone-portrait") : b.icon;
        const tip = b.lower ? this.volumeTip(b.tip) : b.id === "rotate" ? (landscape ? "Rotate to portrait" : "Rotate to landscape") : b.tip;
        const tool = this.tool(t, b.id, icon, tip, live, (cx) => press(b.press, cx));
        if (!b.lower || !live) return tool;
        return tool
          .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); press(b.lower, cx); })
          .on_scroll_wheel((e, cx) => {
            const step = this.wheelSteps(e);
            for (let i = 0; i < Math.abs(step); i++) press(step > 0 ? b.press : b.lower, cx);
          });
      }));
  }

  // Wheel notches as whole steps: a mouse reports lines, a touchpad many small pixel
  // moves, about 20px a step. Positive is up.
  wheelSteps(e) {
    if (e.delta_lines) return Math.sign(e.delta_lines.y);
    const now = Date.now();
    if (!this.wheel || now - this.wheel.at > 250 || e.delta.y * this.wheel.acc < 0) this.wheel = { acc: 0 };
    this.wheel.at = now;
    this.wheel.acc += e.delta.y;
    const steps = Math.trunc(this.wheel.acc / 20);
    this.wheel.acc -= steps * 20;
    return steps;
  }

  tool(t, id, icon, tip, enabled, action, hoverColor) {
    return h_flex().id(`tool-${id}`).size(TOOLBAR - 2).flex_none().items_center().justify_center().rounded(6)
      .text_color(enabled ? t.muted : t.dim).tooltip(tip)
      .when(enabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(hoverColor ?? t.foreground))
        .on_click((_e, cx) => action(cx)))
      .when(!enabled, (el) => el.opacity(0.5))
      .child(svg(`${ICONS}/${icon}.svg`).size(14));
  }

  // Press, drag and release are one finger, as in Maestro's device view.
  screen(w, h, radius) {
    return div().id("screen").flex_none().relative().w(w).h(h)
      .children(setImage
        ? [image(livePath(this.view)).absolute().top(0).left(0).w(w).h(h).rounded(radius)]
        : this.stack.map((i) => image(this.frames[i]).absolute().top(0).left(0).w(w).h(h).rounded(radius)))
      .on_mouse_down("left", (e, cx) => {
        if (this.picking) { this.picking = false; cx.notify(); return; }
        this.focus.focus();
        const p = fraction(e);
        const input = this.session?.input;
        if (!p || !input) return;
        this.touch = { ...p, edge: touchEdge(p) };
        input.touch("begin", p, this.touch.edge);
      })
      .on_mouse_move((e) => {
        const p = fraction(e);
        if (!this.touch || !p) return;
        Object.assign(this.touch, p);
        this.session?.input.touch("move", p, this.touch.edge);
      })
      .on_mouse_up("left", (e) => this.lift(fraction(e)))
      .on_hover((hovered) => { if (!hovered) this.lift(null); })
      .on_scroll_wheel((e) => {
        const p = fraction(e);
        const input = this.session?.input;
        if (!p || !input) return;
        const d = e.delta_lines ? { x: e.delta_lines.x * LINE, y: e.delta_lines.y * LINE } : e.delta;
        input.scroll(-d.x / e.bounds.width, -d.y / e.bounds.height, p);
      });
  }

  render() {
    const t = theme();
    const note = this.note();
    const maxH = this.size.height - ROW - 2 * PAD - GAP - 2 * BEZEL - 2;
    const maxW = this.size.width - 2 * PAD - 2 * BEZEL - 2;
    const screenH = Math.max(1, Math.floor(Math.min(maxH, maxW / this.aspect)));
    const screenW = Math.round(screenH * this.aspect);
    // Corners from the short side, so a landscape screen keeps the phone's corners.
    const radius = Math.round(Math.min(screenW, screenH) * (this.phase.device?.platform === "android" ? 0.055 : 0.13));

    const screen = note == null
      ? this.screen(screenW, screenH, radius)
      : this.placeholder(t, note, screenW, screenH, radius);

    return v_flex().id("herdr-simulator").relative().size_full().p(PAD).gap(GAP)
      .track_focus(this.focus)
      .on_key_down((e, cx) => this.keyDown(e, cx))
      .on_key_up((e, cx) => this.keyUp(e, cx))
      .on_size_change((size, cx) => { this.size = size; cx.notify(); })
      .child(this.toolbar(t))
      .child(v_flex().flex_1().items_center().justify_center()
        .child(div().p(BEZEL).rounded(radius + BEZEL).bg("#1c1c1e").border(1).border_color("#3a3a3c").child(screen)))
      .when(this.picking, (el) => el.child(this.menu(t)));
  }
}
