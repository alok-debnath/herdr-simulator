// The Android emulator can put RGBA directly in a private mmap file. Keep
// that mutable buffer separate from the immutable frames GPUI is decoding.
import { closeSync, ftruncateSync, lstatSync, mkdtempSync, openSync, readSync, rmSync, statfsSync } from "node:fs";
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
    return {
      url: pathToFileURL(path).href,
      close,
      snapshot(width, height, last, pending) {
        if (!(width > 0 && height > 0 && width <= box && height <= box)) return null;
        const size = width * height * 4;
        let index = pool.findIndex((b) => b.buffer !== last?.buffer && b.buffer !== pending?.buffer);
        if (index < 0) index = pool.length;
        if (!pool[index] || pool[index].length < HEADER + size) pool[index] = Buffer.allocUnsafeSlow(HEADER + size);
        const target = pool[index];
        if (readSync(fd, target, HEADER, size, 0) !== size) return null;
        return bitmap(width, height, target);
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
