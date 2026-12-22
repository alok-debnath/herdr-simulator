#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { sdkPaths } from "./mods/herdr-simulator/device-tools.mjs";
import { home, installed, manage, modified, version } from "./installer.mjs";

const usage = `Herdr Simulator ${version}
Usage: herdr-simulator <command> [options]

  install     Choose a pane or the bundled layout
  update      Apply this package version with the installed preferences
  doctor      Check Herdr, device tools and installed files
  rollback    Undo the last update or installation change
  uninstall   Restore the files and shortcuts that preceded installation

  --pane-only     Keep the current layout
  --layout        Include the Simulator tab bar and bundled layout
  --no-shortcuts  Skip adding shortcuts
  --open          Open a pane or switch to the installed layout
  --yes, -y       Use defaults without prompts (pane only on first install)
  --version, -v   Print the package version
  --help, -h      Show this help

Destination: ${home}`;

function run(command, args) {
  return spawnSync(command, args, { encoding: "utf8", windowsHide: true, timeout: 10000 });
}

function check() {
  const app = run("herdr-app", ["--version"]);
  console.log("Node " + process.version + " · " + process.platform + " " + process.arch);
  console.log(app.status === 0 ? app.stdout.trim() : "Herdr CLI missing. Add herdr-app to PATH to open views from the CLI.");
  const paths = sdkPaths(process.platform, process.env, homedir());
  const adb = run(paths.adb, ["version"]);
  const avds = run(paths.emulator, ["-list-avds"]);
  const devices = avds.stdout?.trim().split(/\r?\n/).filter(Boolean) ?? [];
  console.log(adb.status === 0 ? adb.stdout.split(/\r?\n/)[0] : "ADB missing. Check ANDROID_HOME and install SDK Platform-Tools. Expected " + paths.adb);
  console.log(avds.status !== 0 ? "Android emulator unavailable. Check " + paths.emulator :
    devices.length ? "Android devices: " + devices.join(", ") : "Create a virtual device in Android Studio.");
  let ios = false;
  if (process.platform === "darwin") {
    // The view's own Xcode lookup, so doctor reports what the view will find.
    const source = readFileSync(new URL("mods/herdr-simulator/xcode.js", import.meta.url), "utf8");
    const lookup = /WITH_XCODE = `([^`]*)`/.exec(source)[1];
    const xcode = run("sh", ["-c", lookup + "exec xcrun simctl list devices available -j"]);
    if (xcode.status === 0) {
      const { devices } = JSON.parse(xcode.stdout);
      ios = Object.entries(devices).some(([id, list]) => id.includes("SimRuntime.iOS-") && list.length);
    }
    console.log(ios ? "Xcode iOS simulator available." : "For iOS, install Xcode and an iOS simulator runtime.");
  }
  return app.status === 0 && (ios || (adb.status === 0 && avds.status === 0 && devices.length > 0));
}

async function main() {
  const { values: flags, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      "pane-only": { type: "boolean" }, layout: { type: "boolean" },
      "no-shortcuts": { type: "boolean" }, open: { type: "boolean" },
      yes: { type: "boolean", short: "y" }, version: { type: "boolean", short: "v" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (flags.version) return console.log(version);
  if (flags.help || !positionals.length) return console.log(usage);
  const [command] = positionals;
  if (positionals.length !== 1 || !["install", "doctor", "update", "rollback", "uninstall"].includes(command)) {
    throw new Error("Unknown command. Run with --help for usage.");
  }
  const existing = installed();
  if (command === "doctor") {
    const ready = check();
    console.log("Herdr home: " + home);
    const changed = existing ? modified(existing) : [];
    console.log(existing ? `Managed installation ${existing.version} (${existing.full ? "layout" : "pane"})` :
      "No CLI-managed installation. Run install to manage a manual copy.");
    for (const file of changed) console.log("Changed or missing: " + file);
    if (!ready || changed.length) process.exitCode = 1;
    return;
  }
  if (flags.layout && flags["pane-only"]) throw new Error("Choose just one installation mode.");
  if (command !== "install" && (flags.layout || flags["pane-only"] || flags["no-shortcuts"])) {
    throw new Error("Use install to change layout or shortcut preferences.");
  }
  if (command !== "install" && command !== "update") return manage(command);
  let full = flags.layout ? true : flags["pane-only"] ? false : existing?.full;
  let open = flags.open;
  if (command === "install") {
    check();
    if (!flags.yes && process.stdin.isTTY && process.stdout.isTTY && !flags.layout && !flags["pane-only"]) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const choice = await rl.question(`1. Keep current layout (pane)\n2. Install Simulator tab and bundled layout\nChoose [${full ? 2 : 1}]: `);
        if (choice.trim() && !["1", "2"].includes(choice.trim())) throw new Error("Enter 1 or 2.");
        if (choice.trim()) full = choice.trim() === "2";
        open ??= /^y(es)?$/i.test((await rl.question(full ? "Switch to the bundled layout now? [y/N] " : "Open a simulator pane now? [y/N] ")).trim());
      } finally { rl.close(); }
    }
  }
  manage(command, { full, shortcuts: flags["no-shortcuts"] ? false : undefined });
  const args = full ? ["do", "layout.switch", "--name", "herdr-simulator"] :
    ["do", "pane.split", "--direction", "right", "--mod", "herdr-simulator"];
  if (open) {
    const result = run("herdr-app", args);
    if (result.status === 0) return;
    console.warn("Installed, but could not open the view. Start Herdr Desktop first.");
    process.exitCode = 1;
  }
  if (command === "install" || open) console.log("Open with: herdr-app " + args.join(" "));
}

main().catch((e) => { console.error("Herdr Simulator: " + e.message); process.exitCode = 1; });
