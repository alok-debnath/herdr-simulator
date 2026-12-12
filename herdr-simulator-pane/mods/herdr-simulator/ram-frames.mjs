// Herdr invalidates changed assets in batches (~80 ms). Refresh
// a link AFTER it leaves the screen, then reuse it once its cache is cold.
// Prefer private tmpfs on Linux. Other hosts use a hidden backing file
// and a hard link in the same directory (no Windows symlink privileges).
import { linkSync, lstatSync, lutimesSync, mkdtempSync, readlinkSync, renameSync, rmSync,
  symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runtimeDirectory } from "./capture.mjs";
import { join } from "node:path";

const SLOTS = 16;

const screen = fileURLToPath(new URL("../herdr-simulator-screen/", import.meta.url));

export function ramFrames(port, publish, fallback, folder = screen, runtime = runtimeDirectory()) {
  if (!/^([0-9]+|ios-[\w-]+)$/.test(port)) return null;
  const dir = mkdtempSync(runtime ? join(runtime, "herdr-simulator-") : join(folder, ".frames-"));
  const links = [];
  let timer, pending, last, sequence = 0;
  let interval = 1000 / 60;
  let due = performance.now() + 120; // Invalidate paths from a previous session once.
  function close() {
    clearTimeout(timer);
    for (const { link, target } of links) {
      try { if (runtime ? readlinkSync(link) === target : lstatSync(link).ino === lstatSync(target).ino) unlinkSync(link); } catch {}
    }
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  }
  try {
    for (let i = 0; i < SLOTS; i++) {
      const link = join(folder, `ram-${port}-${i}.jpg`);
      const target = join(dir, String(i));
      // Only replace stale links left by another run of this helper.
      const existing = lstatSync(link, { throwIfNoEntry: false });
      if (existing) {
        if (!runtime || !existing.isSymbolicLink() || !readlinkSync(link).startsWith(join(runtime, "herdr-simulator-"))) {
          throw new Error("Frame path already in use");
        }
        unlinkSync(link);
      }
      if (runtime) symlinkSync(target, link);
      else {
        writeFileSync(target, "", { mode: 0o600 });
        linkSync(target, link);
      }
      links.push({ link, target });
    }
  } catch (error) {
    close();
    throw error;
  }

  function flush() {
    timer = null;
    const frame = pending;
    pending = null;
    const slot = sequence % SLOTS;
    try {
      // Three layers stay visible while GPUI decodes the latest image.
      if (sequence >= 4) {
        const now = new Date();
        lutimesSync(links[(sequence - 4) % SLOTS].link, now, now);
      }
      const { png, turned, timestamp, raw } = frame;
      const width = frame.width || png.readUInt32BE(16);
      const height = frame.height || png.readUInt32BE(20);
      if (runtime) {
        writeFileSync(join(dir, "next"), png, { mode: 0o600 });
        renameSync(join(dir, "next"), links[slot].target);
      } else writeFileSync(links[slot].target, png);
      const rotation = turned == null ? "" : `X-Rotation: ${turned}\r\n`;
      const stats = timestamp ? `X-Capture: ${timestamp} ${raw ? "raw" : "png"}\r\n` : "";
      const header = `--frame\r\nX-Slot: ${slot} ${width} ${height}\r\n${rotation}${stats}Content-Length: 0\r\n\r\n`;
      last = { header, png: Buffer.alloc(0) };
      sequence++;
      const now = performance.now();
      due = Math.max(due + interval, now + interval - 2);
      publish(last);
    } catch (error) {
      fallback(error);
    }
  }
  return {
    close,
    setRate(fps) { interval = 1000 / fps; },
    offer(frame) {
      pending = frame;
      if (timer) return;
      const delay = Math.ceil(due - performance.now());
      if (delay <= 0) flush();
      else timer = setTimeout(flush, delay);
    },
    get pending() { return pending?.png; },
    get last() { return last; },
  };
}
