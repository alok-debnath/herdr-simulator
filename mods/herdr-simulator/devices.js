// Every simulator and emulator the picker lists, grouped by platform in this
// order. `start` opens a session: the device, its input, and the host, port
// and path of a multipart stream of its frames.
import { window } from "herdr";
import { simctl } from "./xcode.js";
import { startHelper } from "./serve-sim.js";
import { listEmulators, startAndroid, bootAndroid, stopAndroid } from "./android.js";

// com.apple.CoreSimulator.SimRuntime.iOS-27-2 -> "iOS 27.2"
function runtimeLabel(key) {
  const m = /SimRuntime\.iOS-(\d+)-(\d+)/.exec(key);
  return m ? `iOS ${m[1]}.${m[2]}` : null;
}

async function listSimulators() {
  const output = await simctl("list", "devices", "available", "-j");
  return Object.entries(JSON.parse(output).devices)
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
    boot: (d) => simctl("boot", d.id),
    stop: (d) => simctl("shutdown", d.id),
    start: startHelper },
];

export const platformOf = (d) => PLATFORMS.find((p) => p.id === d.platform);

// Why a platform is missing from the last list, by platform id.
export const problems = new Map();

export async function listDevices() {
  if (window()?.platform !== "macos") return listEmulators();
  // A missing Xcode installation must not block Android, or vice versa.
  const results = await Promise.allSettled(PLATFORMS.map((p) => p.list()));
  PLATFORMS.forEach((p, i) => {
    if (results[i].status === "rejected") problems.set(p.id, String(results[i].reason?.message ?? results[i].reason));
    else problems.delete(p.id);
  });
  const devices = results.flatMap((r) => r.status === "fulfilled" ? r.value : []);
  if (!devices.length && results.every((r) => r.status === "rejected")) throw results[0].reason;
  return devices;
}
