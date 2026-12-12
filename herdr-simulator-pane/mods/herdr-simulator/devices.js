// Every simulator and emulator the picker lists, grouped by platform in this
// order. `start` opens a session: the device, its input, and the host, port
// and path of a multipart stream of its frames.
import { exec, window } from "herdr";
import { startHelper } from "./serve-sim.js";
import { listEmulators, startAndroid, bootAndroid, stopAndroid } from "./android.js";

// com.apple.CoreSimulator.SimRuntime.iOS-27-2 -> "iOS 27.2"
function runtimeLabel(key) {
  const m = /SimRuntime\.iOS-(\d+)-(\d+)/.exec(key);
  return m ? `iOS ${m[1]}.${m[2]}` : null;
}

async function listSimulators() {
  const r = await exec("xcrun", ["simctl", "list", "devices", "available", "-j"]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "xcrun simctl failed");
  return Object.entries(JSON.parse(r.stdout).devices)
    .flatMap(([key, devices]) => {
      const os = runtimeLabel(key);
      return os ? devices.map((d) => ({ platform: "ios", id: d.udid, name: d.name, os, booted: d.state === "Booted" })) : [];
    })
    .sort((a, b) => b.os.localeCompare(a.os, undefined, { numeric: true }) || a.name.localeCompare(b.name));
}

export const PLATFORMS = [
  { id: "android", label: "Android", icon: "android", list: listEmulators,
    boot: bootAndroid, stop: stopAndroid, start: startAndroid },
  { id: "ios", label: "iOS", icon: "apple", list: listSimulators,
    boot: (d) => exec("xcrun", ["simctl", "boot", d.id]),
    stop: (d) => exec("xcrun", ["simctl", "shutdown", d.id]),
    start: startHelper },
];

export const platformOf = (d) => PLATFORMS.find((p) => p.id === d.platform);

export async function listDevices() {
  if (window()?.platform !== "macos") return listEmulators();
  // A missing Xcode installation must not block Android, or vice versa.
  const results = await Promise.allSettled(PLATFORMS.map((p) => p.list()));
  const devices = results.flatMap((r) => r.status === "fulfilled" ? r.value : []);
  if (!devices.length && results.every((r) => r.status === "rejected")) throw results[0].reason;
  return devices;
}
