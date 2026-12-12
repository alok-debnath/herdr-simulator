// Cross-platform installation, including from PowerShell. Never delete
// existing files or replace Herdr's generated declarations, keys or settings.
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const home = resolve(process.env.HERDR_APP_HOME || join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "herdr-app"));
const pane = process.argv.includes("--pane-only");
function install(relative) {
  const to = join(home, relative);
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(join(root, relative), to);
}
function copyMod(folder) {
  const entries = readdirSync(join(root, folder), { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory() && entry.name === "icons") copyMod(join(folder, entry.name));
    if (!entry.isFile() || entry.name === "main.js") continue;
    if (/\.(m?js|svg)$/.test(entry.name) || entry.name.startsWith("LICENSE") || entry.name === "mod.json") {
      install(join(folder, entry.name));
    }
  }
  if (basename(folder) !== "icons") install(join(folder, "main.js"));
}
copyMod("mods/herdr-simulator-screen");
copyMod("mods/herdr-simulator");
if (!pane) {
  copyMod("mods/tabs-herdr-simulator");
  install("layouts/herdr-simulator.json");
}
console.log("Installed Herdr Simulator in " + home);
