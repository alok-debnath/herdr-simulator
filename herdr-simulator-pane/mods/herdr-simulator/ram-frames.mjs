// Herdr invalidates changed assets in batches (~80 ms). Refresh
// a link AFTER it leaves the screen, then reuse it once its cache is cold.
// Each view reports the frames it draws ("SHOWN <seq> ..."), so a
// view that falls behind never has a slot changed or refreshed under it.
// Prefer private tmpfs on Linux. Other hosts use a hidden backing file
// and a hard link in the same directory (no Windows symlink privileges).
import { linkSync, lstatSync, lutimesSync, mkdtempSync, readlinkSync, renameSync, rmSync,
  symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runtimeDirectory } from "./capture.mjs";
import { join } from "node:path";

const SLOTS = 16;
// A refreshed slot is reused only after this, once the watcher has dropped
// Herdr's cached picture of it.
const COLD_MS = 160;
// A view that reports nothing this long while a frame waits for a slot is
// stuck: its slots go back to the ring.
const STUCK_MS = 1000;

const screen = fileURLToPath(new URL("../herdr-simulator-screen/", import.meta.url));

export function ramFrames(port, publish, fallback, folder = screen, runtime = runtimeDirectory()) {
  if (!/^([0-9]+|ios-[\w-]+)$/.test(port)) return null;
  const dir = mkdtempSync(runtime ? join(runtime, "herdr-simulator-") : join(folder, ".frames-"));
  const links = [];
  let timer, pending, last, sequence = 0, cursor = 0, waiting = null;
  let interval = 1000 / 60;
  let due = performance.now();
  // Per slot: the frame in it, and when its link was refreshed (null while a
  // view may still draw it). New links count as refreshed now.
  const slots = Array.from({ length: SLOTS }, () => ({ seq: -1, touched: due }));
  // Per view: the frames it draws, its newest, and when it said so.
  const holders = new Map();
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

  // A frame is out once no view draws it and every view has drawn a newer
  // one. With no reports (an older view), keep the newest four.
  function out(seq, now) {
    for (const [id, held] of holders) {
      if (waiting != null && now - waiting > STUCK_MS && now - held.at > STUCK_MS) holders.delete(id);
    }
    if (!holders.size) return seq < sequence - 3;
    for (const held of holders.values()) if (seq >= held.newest || held.seqs.includes(seq)) return false;
    return true;
  }
  // Refresh links that left every view; return a cold slot, or the wait for one.
  function claim(now) {
    for (let i = 0; i < SLOTS; i++) {
      const slot = slots[i];
      if (slot.touched == null && out(slot.seq, now)) {
        const date = new Date();
        lutimesSync(links[i].link, date, date);
        slot.touched = now;
      }
    }
    let wait = Infinity;
    for (let n = 0; n < SLOTS; n++) {
      const i = (cursor + n) % SLOTS;
      const touched = slots[i].touched;
      if (touched == null) continue;
      if (now - touched >= COLD_MS) return { slot: i };
      wait = Math.min(wait, COLD_MS - (now - touched));
    }
    // Every slot is drawn: a view's next report frees one.
    return { wait: wait === Infinity ? 50 : Math.ceil(wait) };
  }

  function flush() {
    timer = null;
    try {
      const now = performance.now();
      const { slot, wait } = claim(now);
      if (slot == null) {
        waiting ??= now;
        timer = setTimeout(flush, wait);
        return;
      }
      waiting = null;
      const frame = pending;
      pending = null;
      const { png, turned, timestamp, raw } = frame;
      const width = frame.width || png.readUInt32BE(16);
      const height = frame.height || png.readUInt32BE(20);
      if (runtime) {
        writeFileSync(join(dir, "next"), png, { mode: 0o600 });
        renameSync(join(dir, "next"), links[slot].target);
      } else writeFileSync(links[slot].target, png);
      slots[slot] = { seq: sequence, touched: null };
      cursor = (slot + 1) % SLOTS;
      const rotation = turned == null ? "" : `X-Rotation: ${turned}\r\n`;
      const stats = timestamp ? `X-Capture: ${timestamp} ${raw ? "raw" : "png"}\r\n` : "";
      const header = `--frame\r\nX-Slot: ${slot} ${width} ${height}\r\nX-Seq: ${sequence}\r\n${rotation}${stats}Content-Length: 0\r\n\r\n`;
      last = { header, png: Buffer.alloc(0) };
      sequence++;
      due = Math.max(due + interval, performance.now() + interval - 2);
      publish(last);
    } catch (error) {
      fallback(error);
    }
  }
  function kick() {
    if (!pending) return;
    clearTimeout(timer);
    const delay = Math.ceil(due - performance.now());
    if (delay <= 0) flush();
    else timer = setTimeout(flush, delay);
  }
  return {
    close,
    setRate(fps) { interval = 1000 / fps; },
    offer(frame) {
      pending = frame;
      if (!timer) kick();
    },
    // A view's report: the frames it draws now.
    hold(id, seqs) {
      if (!seqs.length || seqs.some((seq) => !Number.isSafeInteger(seq) || seq < 0 || seq >= sequence)) return;
      holders.set(id, { seqs, newest: Math.max(...seqs), at: performance.now() });
      kick();
    },
    // A hidden view keeps its frames for when it shows again, however long.
    pause(id) {
      const held = holders.get(id);
      if (held) held.at = Infinity;
    },
    drop(id) {
      if (holders.delete(id)) kick();
    },
    get pending() { return pending?.png; },
    get last() { return last; },
  };
}

// "SHOWN 10 17 25" from a view: the frames it draws now, or null.
export function shown(line) {
  return /^SHOWN( \d{1,15}){1,8}$/.test(line) ? line.slice(6).split(" ").map(Number) : null;
}
