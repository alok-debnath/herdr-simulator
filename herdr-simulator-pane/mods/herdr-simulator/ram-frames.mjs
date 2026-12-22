// Frames as image files Herdr can draw, without depending on when its file
// watcher runs. Herdr caches a picture per path and drops it when the
// watcher reports the path changed (in batches, ~80 ms, later under load),
// so a path is never written twice:
// - each frame gets its own name, created COLD_MS before its picture is
//   written, so the creation event lands before any view loads it;
// - the picture goes to the link's target, outside Herdr's folder, so
//   writing it reports nothing;
// - a frame's file is deleted only once no view draws it ("SHOWN <seq> ..."
//   from each view) and every view has drawn a newer one.
// Prefer private tmpfs on Linux and the private temp folder on macOS. Other
// hosts use a hidden backing file and a hard link in the same directory (no
// Windows symlink privileges).
import { linkSync, lstatSync, mkdtempSync, readdirSync, readlinkSync, rmSync,
  symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { pictureDirectory } from "./capture.mjs";
import { join } from "node:path";

// Names created ahead of use: enough for COLD_MS at 60 fps.
const AHEAD = 16;
// A name is used only this long after it was created.
const COLD_MS = 160;
// At most this many frames wait for views to move past them.
const LIVE = 24;
// A view that reports nothing this long while frames wait for views is
// stuck: its frames are released.
const STUCK_MS = 1000;

const screen = fileURLToPath(new URL("../herdr-simulator-screen/", import.meta.url));

export function ramFrames(port, publish, fallback, folder = screen, runtime = pictureDirectory()) {
  if (!/^([0-9]+|ios-[\w-]+)$/.test(port)) return null;
  const prefix = `ram-${port}-`;
  const ours = (link) => {
    try { return lstatSync(link).isSymbolicLink() && readlinkSync(link).startsWith(join(runtime, "herdr-simulator-")); } catch { return false; }
  };
  // Links a crashed run left behind point into a runtime folder that is gone.
  if (runtime) {
    for (const name of readdirSync(folder)) if (name.startsWith(prefix) && ours(join(folder, name))) unlinkSync(join(folder, name));
  }
  const dir = mkdtempSync(runtime ? join(runtime, "herdr-simulator-") : join(folder, ".frames-"));
  const session = randomBytes(3).toString("hex");
  // seq -> { name, link, target, created }; names exist before their frames.
  const files = new Map();
  const holders = new Map();
  let timer, pending, last, sequence = 0, created = 0, waiting = null, closed = false;
  let interval = 1000 / 60;
  let due = performance.now();

  function create(seq) {
    const name = `${prefix}${session}-${seq}.jpg`;
    const file = { name, link: join(folder, name), target: join(dir, String(seq)), created: performance.now() };
    if (runtime) symlinkSync(file.target, file.link);
    else {
      writeFileSync(file.target, "", { mode: 0o600 });
      linkSync(file.target, file.link);
    }
    files.set(seq, file);
  }
  function remove(seq) {
    const file = files.get(seq);
    files.delete(seq);
    try { if (runtime ? ours(file.link) : lstatSync(file.link).ino === lstatSync(file.target).ino) unlinkSync(file.link); } catch {}
    try { unlinkSync(file.target); } catch {}
  }
  function close() {
    closed = true;
    clearTimeout(timer);
    for (const seq of [...files.keys()]) remove(seq);
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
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
  function release(now) {
    for (const seq of files.keys()) if (seq < sequence && out(seq, now)) remove(seq);
    while (created < sequence + AHEAD) create(created++);
  }

  function flush() {
    timer = null;
    try {
      const now = performance.now();
      release(now);
      const file = files.get(sequence);
      let live = 0;
      for (const seq of files.keys()) if (seq < sequence) live++;
      // Too many frames wait for views: hold this one until a view reports.
      if (live >= LIVE) {
        waiting ??= now;
        timer = setTimeout(flush, 16);
        return;
      }
      waiting = null;
      if (now - file.created < COLD_MS) {
        timer = setTimeout(flush, Math.max(4, Math.ceil(COLD_MS - (now - file.created))));
        return;
      }
      const frame = pending;
      pending = null;
      const { png, turned, timestamp, raw } = frame;
      const width = frame.width || png.readUInt32BE(16);
      const height = frame.height || png.readUInt32BE(20);
      writeFileSync(file.target, png, { mode: 0o600 });
      const rotation = turned == null ? "" : `X-Rotation: ${turned}\r\n`;
      const stats = timestamp ? `X-Capture: ${timestamp} ${raw ? "raw" : "png"}\r\n` : "";
      const header = `--frame\r\nX-Frame: ${file.name} ${width} ${height}\r\nX-Seq: ${sequence}\r\n${rotation}${stats}Content-Length: 0\r\n\r\n`;
      last = { header, png: Buffer.alloc(0) };
      sequence++;
      due = Math.max(due + interval, performance.now() + interval - 2);
      publish(last);
    } catch (error) {
      fallback(error);
    }
  }
  function kick() {
    if (!pending || closed) return;
    clearTimeout(timer);
    const delay = Math.ceil(due - performance.now());
    if (delay <= 0) flush();
    else timer = setTimeout(flush, delay);
  }

  try {
    while (created < AHEAD) create(created++);
  } catch (error) {
    close();
    throw error;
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
      if (closed || !seqs.length || seqs.some((seq) => !Number.isSafeInteger(seq) || seq < 0 || seq >= sequence)) return;
      holders.set(id, { seqs, newest: Math.max(...seqs), at: performance.now() });
      try { release(performance.now()); } catch (error) { return fallback(error); }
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
