// Builds herdr-simulator-pane/, the pane-only folder the Herdr gallery lists
// under Mods. It is generated from the root mods, RECIPE.md and keys.json:
// edit those, then run `node scripts/gallery.mjs`. tests/gallery.test.mjs
// fails when the committed folder is out of date.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { sources } from "../installer.mjs";

export const root = fileURLToPath(new URL("..", import.meta.url));
export const folder = join(root, "herdr-simulator-pane");
// Captured separately; the build keeps whatever is there.
export const assets = new Set(["preview.png"]);

// Layout-only regions are dropped; pane-only regions, kept as comments in
// the root recipe so GitHub hides them, are uncommented.
export function paneRecipe(text) {
  // Windows checkouts may use CRLF; the markers are matched on LF.
  text = text.replaceAll("\r\n", "\n");
  for (const marker of ["<!-- layout-only -->", "<!-- pane-only"]) {
    if (!text.includes(marker)) throw new Error("RECIPE.md lost its " + marker + " markers");
  }
  return text
    .replace(/<!-- layout-only -->\n[\s\S]*?<!-- \/layout-only -->\n/g, "")
    .replace(/<!-- pane-only\n([\s\S]*?)-->\n/g, "$1")
    .replace(/^# Herdr Simulator\n/, "# Herdr Simulator pane\n");
}

export function build() {
  const files = {};
  for (const [name, body] of Object.entries(sources(false))) files[name] = body;
  const keys = JSON.parse(readFileSync(join(root, "keys.json"), "utf8"));
  files["keys.json"] = JSON.stringify({ global: keys.global }, null, 2) + "\n";
  files["RECIPE.md"] = paneRecipe(readFileSync(join(root, "RECIPE.md"), "utf8"));
  return files;
}

export function listed(dir = folder) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) out.push(relative(folder, join(entry.parentPath, entry.name)).replaceAll("\\", "/"));
  }
  return out.sort();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const files = build();
  for (const name of listed()) if (!assets.has(name) && !(name in files)) rmSync(join(folder, name));
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), body);
  }
  console.log("Wrote " + Object.keys(files).length + " files to herdr-simulator-pane/");
}
