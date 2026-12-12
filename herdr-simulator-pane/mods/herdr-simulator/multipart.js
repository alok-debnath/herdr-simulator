// Reads the multipart frame streams both helpers serve (serve-sim's MJPEG on
// iOS, android-stream.mjs on Android). Runs inside Herdr: Uint8Array only.
const HEADER_MAX = 4096;
const FRAME_MAX = 32 * 1024 * 1024;

function headerEnd(buf, len) {
  for (let i = 0; i + 3 < len; i++) {
    if (buf[i] === 13 && buf[i + 1] === 10 && buf[i + 2] === 13 && buf[i + 3] === 10) return i;
  }
  return -1;
}

// Width over height, from a PNG's IHDR or a JPEG's start-of-frame.
export function imageAspect(bytes) {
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

// push(chunk) calls part(header, body) for each complete part; body is a copy
// (empty for slot announcements). Throws on a stream that is not multipart.
export function parts(part, initial = 1 << 20) {
  let buf = new Uint8Array(initial);
  let len = 0;
  return (chunk) => {
    if (len + chunk.length > buf.length) {
      const grown = new Uint8Array((len + chunk.length) * 2);
      grown.set(buf.subarray(0, len));
      buf = grown;
    }
    buf.set(chunk, len);
    len += chunk.length;
    for (;;) {
      const head = headerEnd(buf, Math.min(len, HEADER_MAX));
      if (head < 0) {
        if (len >= HEADER_MAX) throw new Error("Invalid simulator stream");
        return;
      }
      const header = String.fromCharCode(...buf.subarray(0, head));
      const length = /Content-Length: (\d+)/i.exec(header);
      const start = head + 4;
      const end = length ? start + Number(length[1]) : start;
      if (end > FRAME_MAX + HEADER_MAX) throw new Error("Frame exceeds display limit");
      if (len < end) return;
      if (length) part(header, buf.slice(start, end));
      buf.copyWithin(0, end, len);
      len -= end;
    }
  };
}
