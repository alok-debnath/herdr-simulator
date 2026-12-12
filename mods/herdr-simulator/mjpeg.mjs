export function jpegSize(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  for (let i = 2; i + 9 < bytes.length;) {
    if (bytes[i] !== 0xff) return null;
    const marker = bytes[i + 1];
    if (marker >= 0xc0 && marker <= 0xc3) {
      const width = bytes.readUInt16BE(i + 7);
      const height = bytes.readUInt16BE(i + 5);
      return width && height ? { width, height } : null;
    }
    i += 2 + bytes.readUInt16BE(i + 2);
  }
  return null;
}

// HTTP has already removed the transfer coding. Buffer only one part and
// accept arbitrary TCP boundaries, including inside the Content-Length.
export function multipart(receive) {
  let head = Buffer.alloc(0);
  let frame, offset;
  return (chunk) => {
    while (chunk.length) {
      if (!frame) {
        if (head.length) chunk = Buffer.concat([head, chunk]);
        const end = chunk.indexOf("\r\n\r\n");
        if (end < 0 && chunk.length <= 8192) { head = chunk; return; }
        if (end < 0 || end > 8192) throw new Error("Invalid MJPEG header");
        const size = Number(/Content-Length:\s*(\d+)/i.exec(chunk.toString("ascii", 0, end))?.[1]);
        if (!(size > 0 && size <= 32 * 1024 * 1024)) throw new Error("Invalid MJPEG frame size");
        head = Buffer.alloc(0);
        frame = Buffer.allocUnsafe(size);
        offset = 0;
        chunk = chunk.subarray(end + 4);
      }
      const n = chunk.copy(frame, offset);
      offset += n;
      chunk = chunk.subarray(n);
      if (offset === frame.length) {
        receive(frame);
        frame = null;
      }
    }
  };
}
