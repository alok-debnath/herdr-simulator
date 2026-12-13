// Local JPEG relay for serve-sim. Keep the original WebSocket for input.
import http from "node:http";
import { createServer } from "node:net";
import { ramFrames, shown } from "./ram-frames.mjs";
import { send } from "./frames.mjs";
import { jpegSize, multipart } from "./mjpeg.mjs";

const [, , source, id] = process.argv;
const url = new URL(source);
if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    || !url.pathname.endsWith("/stream.mjpeg") || !/^ios-[\w-]+$/.test(id)) process.exit(1);

let ring;
const stop = () => process.exit(0);
const timeout = setTimeout(stop, 5000);
process.on("exit", () => ring?.close());
process.once("SIGTERM", stop);
const server = createServer((socket) => {
  socket.on("error", () => socket.destroy());
  socket.once("data", () => {
    if (ring) return socket.destroy();
    server.close();
    socket.on("close", stop);
    socket.setNoDelay(true);
    ring = ramFrames(id, (packet) => {
      clearTimeout(timeout);
      send(socket, packet);
    }, stop);
    if (!ring) return stop();
    let pending = "";
    socket.setEncoding("latin1");
    socket.on("data", (chunk) => {
      pending += chunk;
      if (pending.length > 1024) return socket.destroy();
      const lines = pending.split("\n");
      pending = lines.pop();
      for (const line of lines) {
        const seqs = shown(line);
        if (seqs) ring.hold(socket, seqs);
      }
    });
    const request = http.get(url, (response) => {
      if (response.statusCode !== 200) return stop();
      let previous;
      const parse = multipart((png) => {
        if (previous?.equals(png)) return;
        const size = jpegSize(png);
        if (!size) return stop();
        previous = png;
        ring.offer({ png, ...size });
      });
      response.on("data", parse);
      response.on("error", stop);
      response.on("end", stop);
    });
    request.on("error", stop);
  });
});
server.listen(0, "127.0.0.1", () => process.send(server.address().port));
