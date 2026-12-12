// Read one field from the emulator controller protobuf.
function fieldValue(msg, number) {
  let i = 0;
  const read = () => {
    let v = 0;
    for (let shift = 0; ; shift += 7) {
      const b = msg[i++];
      v += (b & 127) * 2 ** shift;
      if (!(b & 128)) return v;
    }
  };
  while (i < msg.length) {
    const key = read();
    const type = key & 7;
    if (type === 2) {
      const len = read();
      if (key >> 3 === number) return msg.subarray(i, i + len);
      i += len;
    } else if (type === 0) {
      const value = read();
      if (key >> 3 === number) return value;
    }
    else if (type === 1) i += 8;
    else if (type === 5) i += 4;
    else return null;
  }
  return null;
}

// Image.format.rotation.rotation. Proto3 omits the zero (portrait) enum.
export function screenshot(message) {
  const format = fieldValue(message, 1);
  const rotation = format && fieldValue(format, 2);
  return {
    png: fieldValue(message, 4),
    width: format && fieldValue(format, 3),
    height: format && fieldValue(format, 4),
    timestamp: fieldValue(message, 6),
    turned: rotation ? fieldValue(rotation, 1) ?? 0 : null,
  };
}

// Fill a gRPC header and body once, even when a PNG spans many HTTP/2 chunks.
export function messages(receive) {
  const header = Buffer.alloc(5);
  let target = header;
  let offset = 0;
  return (chunk) => {
    for (let i = 0; i < chunk.length;) {
      const n = chunk.copy(target, offset, i);
      i += n;
      offset += n;
      if (offset !== target.length) return;
      offset = 0;
      if (target === header) {
        const length = header.readUInt32BE(1);
        if (length > 32 * 1024 * 1024) throw new Error("Oversized screenshot");
        if (length) target = Buffer.allocUnsafe(length);
      } else {
        receive(target);
        target = header;
      }
    }
  };
}

// A slow viewer retains just the latest pending frame, including the final
// frame when an animation stops.
export function send(socket, frame) {
  if (socket.destroyed) return;
  if (socket.writingFrame) {
    socket.nextFrame = frame;
    return;
  }
  socket.writingFrame = true;
  socket.cork();
  socket.write(frame.header);
  socket.write(frame.png);
  socket.write("\r\n", () => {
    socket.writingFrame = false;
    const next = socket.nextFrame;
    socket.nextFrame = null;
    if (next) send(socket, next);
  });
  socket.uncork();
}
