// The Android emulator can put RGBA directly in a private mmap file. Keep
// that mutable buffer separate from the immutable frames GPUI is decoding.
import { tmpdir } from "node:os";
import { closeSync, ftruncateSync, lstatSync, mkdtempSync, openSync, readSync, rmSync, statSync, statfsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const varint = (n) => {
  const out = [];
  for (; n > 127; n >>>= 7) out.push((n & 127) | 128);
  out.push(n);
  return out;
};

export function requestFormat(box, url) {
  const format = [8, url ? 1 : 0, 24, ...varint(box), 32, ...varint(box)];
  if (url) {
    const path = Buffer.from(url);
    const transport = [8, 1, 18, ...varint(path.length), ...path];
    format.push(50, ...varint(transport.length), ...transport);
  }
  return Buffer.from(format);
}

// Top-down BITMAPV4 with explicit RGBA masks. No pixel loop, compression
// or channel swapping in JS. GPUI identifies files by their magic bytes.
export const HEADER = 122;
export function bitmap(width, height, buffer) {
  const size = width * height * 4;
  const bmp = buffer.subarray(0, HEADER + size);
  bmp.fill(0, 0, HEADER);
  bmp.write("BM");
  bmp.writeUInt32LE(bmp.length, 2);
  bmp.writeUInt32LE(HEADER, 10);
  bmp.writeUInt32LE(108, 14);
  bmp.writeInt32LE(width, 18);
  bmp.writeInt32LE(-height, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(32, 28);
  bmp.writeUInt32LE(3, 30);
  bmp.writeUInt32LE(size, 34);
  bmp.writeUInt32LE(0xff, 54);
  bmp.writeUInt32LE(0xff00, 58);
  bmp.writeUInt32LE(0xff0000, 62);
  bmp.writeUInt32LE(0xff000000, 66);
  bmp.writeUInt32LE(0x73524742, 70);
  return bmp;
}

export function runtimeDirectory() {
  const path = process.env.XDG_RUNTIME_DIR;
  if (process.platform !== "linux" || !path) return null;
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077)) return null;
  return statfsSync(path).type === 0x01021994 ? path : null;
}

// Where frame pictures go, linked from the screen mod's folder: tmpfs on Linux,
// the per-user temp folder on macOS. Writing a hard link's backing file would
// report the drawn path as changed there, and Herdr would reload every frame.
export function pictureDirectory() {
  if (process.platform !== "darwin") return runtimeDirectory();
  try {
    const path = tmpdir();
    const stat = statSync(path);
    return stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o077) ? path : null;
  } catch { return null; }
}

export function openCapture(box) {
  const runtime = runtimeDirectory();
  if (!runtime) return null;
  const { bavail, bsize } = statfsSync(runtime);
  if (bavail * bsize < box * box * 4 * 20) return null;
  const dir = mkdtempSync(join(runtime, "herdr-capture-"));
  const path = join(dir, "screen");
  let fd;
  function close() {
    if (fd != null) closeSync(fd);
    fd = null;
    rmSync(dir, { recursive: true, force: true });
  }
  try {
    fd = openSync(path, "wx+", 0o600);
    ftruncateSync(fd, box * box * 4);
    // Last, pending and next must never alias. Reuse storage on steady frames.
    const pool = [];
    let scratch = Buffer.alloc(0);
    const stats = { torn: 0, dropped: 0 };
    return {
      url: pathToFileURL(path).href,
      stats,
      close,
      snapshot(width, height, ...busy) {
        if (!(width > 0 && height > 0 && width <= box && height <= box)) return null;
        const size = width * height * 4;
        // Never overwrite a frame still waiting to be written or on show.
        let index = pool.findIndex((b) => !busy.some((frame) => frame?.buffer === b.buffer));
        if (index < 0) index = pool.length;
        if (!pool[index] || pool[index].length < HEADER + size) pool[index] = Buffer.allocUnsafeSlow(HEADER + size);
        const target = pool[index];
        if (scratch.length < size) scratch = Buffer.allocUnsafeSlow(size);
        // The emulator rewrites this one buffer in place for the next frame,
        // so a read can mix two frames (a torn picture). Read twice and keep
        // the copy only when both agree; a write in progress means another
        // frame message follows, so dropping this one loses nothing.
        if (readSync(fd, target, HEADER, size, 0) !== size) return null;
        for (let attempt = 0; attempt < 3; attempt++) {
          if (readSync(fd, scratch, 0, size, 0) !== size) return null;
          if (scratch.compare(target, HEADER, HEADER + size, 0, size) === 0) return bitmap(width, height, target);
          scratch.copy(target, HEADER, 0, size);
          stats.torn++;
        }
        stats.dropped++;
        return null;
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
