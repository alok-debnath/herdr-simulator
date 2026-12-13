// Synthetic frame source for run.sh. Serves 160 solid-color PNGs whose red
// channel is the frame number (green 255), one every INTERVAL ms, the way
// android-stream.mjs serves them: shared slots for /ram/<home>, image bytes
// otherwise. Logs "<ms epoch> <frame>" per frame sent.
// usage: node frames.mjs <port> <group: digits> <interval ms> <log>
import net from "node:net";
import { appendFileSync, writeFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { ramFrames, shown } from "../../mods/herdr-simulator/ram-frames.mjs";

const [, , port, group, interval = "25", log] = process.argv;
// BENCH_STALL=<ms>: hold slot headers and deliver them in bursts, the way a
// view busy with input reads several at once and skips to the newest.
const stall = Number(process.env.BENCH_STALL || 0);
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  return Buffer.concat([u32(data.length), body, u32(crc32(body))]);
};
// BENCH_NOISE=1: noise around the sampled center, so each frame takes as
// long to decode as a real screen.
const noise = Boolean(process.env.BENCH_NOISE);
const frames = [];
for (let i = 1; i <= 160; i++) {
  const row = Buffer.alloc(540 * 3 + 1);
  row.fill(Buffer.from([i, 255, 0]), 1);
  const random = noise ? randomBytes(1200 * row.length) : null;
  const rows = Array.from({ length: 1200 }, (_, y) => {
    if (!noise || Math.abs(y - 600) < 200) return row;
    const busy = random.subarray(y * row.length, (y + 1) * row.length);
    busy[0] = 0;
    return busy;
  });
  frames.push(Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", Buffer.concat([u32(540), u32(1200), Buffer.from([8, 2, 0, 0, 0])])),
    chunk("IDAT", deflateSync(Buffer.concat(rows), { level: 1 })),
    chunk("IEND", Buffer.alloc(0)),
  ]));
}
writeFileSync(log, "");
const server = net.createServer((socket) => socket.once("data", (request) => {
  server.close();
  const text = request.toString("latin1");
  socket.write("HTTP/1.1 200 OK\r\nContent-Type: multipart/x-mixed-replace; boundary=frame\r\n\r\n");
  const home = /^GET \/ram\/([^ ]+) /.exec(text);
  let held = "";
  if (stall) setInterval(() => { if (held) socket.write(held); held = ""; }, stall).unref();
  const ring = home && ramFrames(group, (packet) => (stall ? (held += packet.header + "\r\n") : socket.write(packet.header + "\r\n")),
    (error) => { console.error(error); process.exit(1); },
    join(decodeURIComponent(home[1]), "mods", "herdr-simulator-screen"));
  if (home && !ring) { console.error("frames.mjs: shared slots unavailable for group " + group); process.exit(1); }
  let lines = "";
  socket.on("data", (chunk) => {
    const all = (lines + chunk.toString("latin1")).split("\n");
    lines = all.pop();
    for (const line of all) { const seqs = shown(line); if (seqs) ring?.hold(socket, seqs); }
  });
  // Give the view time to settle before the first numbered frame.
  setTimeout(() => {
    let i = 0;
    const timer = setInterval(() => {
      const png = frames[i++];
      appendFileSync(log, `${Date.now()} ${i}\n`);
      if (ring) ring.offer({ png, turned: 0 });
      else socket.write(Buffer.concat([Buffer.from(`--frame\r\nContent-Length: ${png.length}\r\n\r\n`), png, Buffer.from("\r\n")]));
      if (i === frames.length) {
        clearInterval(timer);
        setTimeout(() => { ring?.close(); socket.destroy(); process.exit(0); }, 1500);
      }
    }, Number(interval));
  }, 1500);
}));
server.listen(Number(port), "127.0.0.1");
