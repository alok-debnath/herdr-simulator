// Unmanaged copy of the mods (and, without --pane-only, the layout) into
// Herdr's home: no shortcuts, rollback or uninstall. Prefer `node cli.mjs install`.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { home, sources } from "./installer.mjs";

for (const [name, body] of Object.entries(sources(!process.argv.includes("--pane-only")))) {
  mkdirSync(dirname(join(home, name)), { recursive: true });
  writeFileSync(join(home, name), body);
}
console.log("Installed Herdr Simulator in " + home);
