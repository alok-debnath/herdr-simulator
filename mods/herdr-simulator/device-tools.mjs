// Runs outside Herdr. Use executable paths and argv on all hosts, including
// Windows, where sh, nc, sed, and nohup generally aren't available.
import { execFile, spawn, fork } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, win32, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createConnection } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

export function sdkPaths(os, env, home) {
  const windows = os === "win32";
  const path = windows ? win32 : posix;
  const android = env.ANDROID_USER_HOME || path.join(home, ".android");
  const sdk = env.ANDROID_HOME || env.ANDROID_SDK_ROOT || (windows
    ? path.join(env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "Android", "Sdk")
    : path.join(home, os === "darwin" ? "Library/Android/sdk" : "Android/Sdk"));
  const ext = windows ? ".exe" : "";
  return {
    emulator: path.join(sdk, "emulator", "emulator" + ext),
    adb: path.join(sdk, "platform-tools", "adb" + ext),
    avds: env.ANDROID_AVD_HOME || path.join(android, "avd"),
  };
}

const paths = sdkPaths(process.platform, process.env, homedir());
const run = promisify(execFile);
async function output(bin, ...args) {
  const { stdout } = await run(bin, args, { windowsHide: true, timeout: 7000 });
  return stdout.trim();
}

function setting(file, name) {
  try {
    const line = readFileSync(file, "utf8").split(/\r?\n/).find((line) => line.split("=")[0].trim() === name);
    return line?.slice(line.indexOf("=") + 1).trim();
  } catch { return undefined; }
}

async function running() {
  if (!existsSync(paths.adb)) return new Map();
  const connected = await output(paths.adb, "devices");
  const devices = [...connected.matchAll(/^(emulator-\d+)\s+device\b/gm)];
  const named = await Promise.all(devices.map(async ([, serial]) => {
    const name = await output(paths.adb, "-s", serial, "emu", "avd", "name").catch(() => "");
    return [name.split(/\r?\n/)[0], serial];
  }));
  // One AVD can run more than once (-read-only instances): keep every serial,
  // lowest console port first.
  const byName = new Map();
  for (const [name, serial] of named.sort((a, b) => a[1].localeCompare(b[1], undefined, { numeric: true }))) {
    byName.set(name, [...(byName.get(name) ?? []), serial]);
  }
  return byName;
}

async function list() {
  if (!existsSync(paths.emulator)) return [];
  const [names, online] = await Promise.all([output(paths.emulator, "-list-avds"), running()]);
  const arch = process.arch === "arm64" ? "arm" : "x86";
  return names.split(/\r?\n/).map((n) => n.trim()).filter((n) => /^[\w.-]+$/.test(n)).flatMap((avd) => {
    const dir = setting(join(paths.avds, avd + ".ini"), "path") || join(paths.avds, avd + ".avd");
    const file = join(dir, "config.ini");
    const abi = setting(file, "abi.type");
    const api = /android-(\d+)/.exec(setting(file, "image.sysdir.1"))?.[1];
    const [serial, ...more] = online.get(avd) ?? [];
    const device = {
      platform: "android", id: "avd:" + avd, avd, name: avd.replaceAll("_", " "),
      os: api ? "Android API " + api : "Android", booted: !!serial,
      serial, adb: paths.adb,
      unusable: !serial && abi && !abi.startsWith(arch) ? abi + " image, can't run on this machine" : null,
    };
    // Further instances of the same AVD are separate devices, pinned to their serial.
    return [device, ...more.map((extra) => ({
      ...device, id: `avd:${avd}@${extra}`, name: `${device.name} (${extra.slice(9)})`, serial: extra, instance: true,
    }))];
  });
}

// log: a file for the child's stderr, rewritten on each start, so a helper
// that falls back or fails leaves a reason behind.
function detach(bin, args, log) {
  return new Promise((resolve, reject) => {
    let fd = "ignore";
    try { if (log) fd = openSync(log, "w", 0o600); } catch {}
    const child = spawn(bin, args, { stdio: ["ignore", "ignore", fd], windowsHide: true, detached: true });
    if (typeof fd === "number") closeSync(fd);
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(); });
  });
}

function listening(port) {
  return new Promise((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    function end(ok) { socket.destroy(); resolve(ok); }
    socket.once("connect", () => end(true));
    socket.once("error", () => end(false));
    socket.setTimeout(250, () => end(false));
  });
}

// Keep the MJPEG relay local and allocate a private port per view. A
// failed startup leaves the original direct serve-sim connection available.
function startRelay(url, id) {
  return new Promise((resolve, reject) => {
    const child = fork(new URL("ios-stream.mjs", import.meta.url), [url, id], {
      detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    const timeout = setTimeout(() => child.kill(), 3000);
    child.once("error", reject);
    child.once("exit", () => {
      clearTimeout(timeout);
      reject(new Error("Could not start iOS display relay"));
    });
    child.once("message", (port) => {
      clearTimeout(timeout);
      child.disconnect();
      child.unref();
      resolve(port);
    });
  });
}

async function main(action, name, width) {
  if (action === "ios-stream") return startRelay(name, width);
  if (action === "list") return list();
  if (action === "serial") return (await running()).get(name)?.[0] || null;
  if (action === "boot") {
    if (!/^[\w.-]+$/.test(name)) throw new Error("Invalid emulator name");
    await detach(paths.emulator, ["-avd", name, "-no-window", "-no-audio"]);
    return true;
  }
  if (action !== "stream" || !/^emulator-\d+$/.test(name)) throw new Error("Invalid emulator action");
  const consolePort = name.slice(9);
  const port = 27000 + Number(consolePort);
  if (await listening(port)) return port;
  const script = fileURLToPath(new URL("android-stream.mjs", import.meta.url));
  await detach(process.execPath, [script, consolePort, String(port), width], join(tmpdir(), `herdr-simulator-${port}.log`));
  for (let i = 0; i < 50; i++) {
    await sleep(i < 5 ? 20 : 100);
    if (await listening(port)) return port;
  }
  throw new Error("Android display service did not start. Check emulator gRPC availability.");
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(...process.argv.slice(2)).then((value) => console.log(JSON.stringify(value))).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
