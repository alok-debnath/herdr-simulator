// A short history of why views left "live": reconnects, errors, pauses and
// Herdr reloading the mod (a reload shows as a new "open" without a "close").
// Kept in data/, which Herdr's file watcher ignores, so writing it reloads
// nothing. The last 300 lines survive; read it with:
//   tail ~/.config/herdr-app/data/herdr-simulator/events.log
import { appHome } from "herdr";
import { mkdir, writeFile } from "fs/promises";

const MAX = 300;
const lines = (globalThis.__herdrSimulatorEvents ??= []);
let writing = false;
let dirty = false;

export function logEvent(view, text) {
  lines.push(`${new Date().toISOString()} ${view} ${text}`);
  if (lines.length > MAX) lines.splice(0, lines.length - MAX);
  if (!writing) flush();
  else dirty = true;
}

async function flush() {
  writing = true;
  const dir = `${appHome()}/data/herdr-simulator`;
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(`${dir}/events.log`, lines.join("\n") + "\n");
  } catch {}
  writing = false;
  if (dirty) {
    dirty = false;
    flush();
  }
}
