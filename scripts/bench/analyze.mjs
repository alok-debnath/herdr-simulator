// Compares frames sent (frames.mjs log) with pixels seen (sample.py output).
// usage: node analyze.mjs <sent log> <samples>; prints one JSON line.
import { readFileSync } from "node:fs";
const [, , sentFile, seenFile] = process.argv;
const lines = (f) => readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => l.split(" ").map(Number));
const sent = new Map(lines(sentFile).map(([t, i]) => [i, t]));
const first = sent.get(1), last = sent.get(160);
const seen = lines(seenFile).filter(([t]) => t >= first);
const frames = seen.filter(([, r, g]) => g === 255 && sent.has(r));
const delays = frames.map(([t, r]) => t - sent.get(r)).sort((a, b) => a - b);
const pick = (q) => delays[Math.min(delays.length - 1, Math.floor(q * delays.length))];
let backwards = 0;
for (let i = 1; i < frames.length; i++) if (frames[i][1] < frames[i - 1][1]) backwards++;
// Before the first frame shows, the view is still connecting.
const start = frames[0]?.[0] ?? Infinity;
const blanks = seen.filter(([t, , g]) => g !== 255 && t > start && t < last + 300).length;
const final = frames.at(-1)?.[1] ?? 0;
console.log(JSON.stringify({ shown: frames.length, median: pick(0.5), p95: pick(0.95), backwards, blanks, final }));
