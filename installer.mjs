import {
  existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync,
  rmdirSync, unlinkSync, writeFileSync,
} from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { join, dirname, resolve, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { isDeepStrictEqual } from "node:util";

const root = dirname(fileURLToPath(import.meta.url));
const source = (file) => readFileSync(join(root, file), "utf8");
export const version = JSON.parse(source("package.json")).version;
export const home = resolve(process.env.HERDR_APP_HOME ||
  join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "herdr-app"));
const stateFile = ".herdr-simulator/install.json";
const keys = "keys.json";
const layout = "layouts/herdr-simulator.json";
const hash = (text) => text === null ? null : createHash("sha256").update(text).digest("hex");

export function sources(full) {
  const files = {};
  const mods = ["herdr-simulator-screen", "herdr-simulator"];
  if (full) mods.push("tabs-herdr-simulator");
  function copy(folder) {
    for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
      const path = folder + "/" + entry.name;
      if (entry.isDirectory() && entry.name === "icons") copy(path);
      if (!entry.isFile() || entry.name === "main.js") continue;
      if (/\.(m?js|svg)$/.test(entry.name) || entry.name.startsWith("LICENSE") || entry.name === "mod.json") {
        files[path] = source(path);
      }
    }
    if (!folder.endsWith("/icons")) files[folder + "/main.js"] = source(folder + "/main.js");
  }
  for (const mod of mods) copy("mods/" + mod);
  if (full) files[layout] = source(layout);
  return files;
}

// Refuse paths outside the installation, including linked mod directories.
function destination(name) {
  if (![stateFile, keys, layout].includes(name) &&
      !/^mods\/(herdr-simulator(-screen)?|tabs-herdr-simulator)\/(icons\/)?[\w.-]+$/.test(name)) {
    throw new Error("Unexpected installation path " + name);
  }
  const path = resolve(home, name);
  const rel = relative(home, path);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new Error("Invalid path " + name);
  for (let part = path; part !== home; part = dirname(part)) {
    if (lstatSync(part, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error("Refusing to replace a linked path " + part);
    }
  }
  return path;
}

function current(name) {
  const path = destination(name);
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

export function installed() {
  const text = current(stateFile);
  if (text === null) return null;
  const state = JSON.parse(text);
  if (state.schema !== 1) throw new Error("Unsupported installer state. Use a newer CLI.");
  return state;
}

function write(name, body) {
  const path = destination(name);
  if (body === null) {
    if (existsSync(path)) unlinkSync(path);
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  const temp = join(dirname(path), "." + randomUUID());
  try {
    writeFileSync(temp, body, { mode: 0o600, flag: "wx" });
    renameSync(temp, path);
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
}

function apply(changes, state) {
  changes.set(stateFile, state ? JSON.stringify(state) : null);
  const undo = [];
  try {
    for (const [name, body] of changes) {
      const before = current(name);
      if (before === body) continue;
      write(name, body);
      undo.push([name, before]);
    }
  } catch (error) {
    for (const [name, body] of undo.reverse()) write(name, body);
    throw error;
  }
  for (const [name, body] of changes) {
    if (body !== null) continue;
    let dir = dirname(destination(name));
    while (dir !== home && dir !== join(home, "mods") && dir !== join(home, "layouts")) {
      try { rmdirSync(dir); } catch { break; }
      dir = dirname(dir);
    }
  }
}

function bindings(state, wanted, changes) {
  const prior = state.keys;
  if (!wanted && !prior) return;
  let text;
  let data;
  try {
    text = current(keys);
    data = JSON.parse(text ?? "{}");
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("expected an object");
  } catch (error) {
    console.warn("Leaving keys.json unchanged. " + error.message);
    return;
  }
  const added = {};
  const defaults = JSON.parse(source(keys));
  let edited = false;
  const owned = prior?.added ?? {};
  for (const scope of new Set([...Object.keys(owned), ...Object.keys(defaults)])) {
    const entry = data[scope];
    const desired = wanted && (scope === "global" || state.full);
    if (Object.hasOwn(owned, scope)) {
      if (!isDeepStrictEqual(entry?.["cmd-shift-s"], owned[scope])) continue;
      if (desired) added[scope] = owned[scope];
      else {
        delete entry["cmd-shift-s"];
        if (!Object.keys(entry).length && prior.created.includes(scope)) delete data[scope];
        edited = true;
      }
    } else if (desired && defaults[scope]) {
      if (Object.hasOwn(data, scope) && (!entry || typeof entry !== "object" || Array.isArray(entry) ||
          Object.hasOwn(entry, "cmd-shift-s"))) {
        console.warn("Kept existing shortcut configuration in " + scope + ".");
        continue;
      }
      data[scope] ??= {};
      added[scope] = data[scope]["cmd-shift-s"] = defaults[scope]["cmd-shift-s"];
      edited = true;
    }
  }
  const original = prior ? prior.original : text;
  const initial = JSON.parse(original ?? "{}");
  const next = isDeepStrictEqual(data, initial) ? original : JSON.stringify(data, null, 2) + "\n";
  if (edited) changes.set(keys, next);
  state.keys = Object.keys(added).length ? {
    original, added, created: Object.keys(added).filter((scope) => !Object.hasOwn(initial, scope)),
  } : null;
}

export function manage(action, options = {}) {
  const previous = installed();
  if (!previous && action !== "install") throw new Error("No CLI-managed installation here. Run install first.");
  const changes = new Map();
  if (action === "rollback") {
    const snapshot = previous.rollback;
    if (!snapshot) throw new Error("No previous update to roll back.");
    for (const [name, entry] of Object.entries(snapshot.changes)) {
      if (hash(current(name)) !== entry.after) throw new Error("Rollback stopped to preserve local edits in " + name);
      changes.set(name, entry.before);
    }
    apply(changes, snapshot.state);
    console.log("Restored Herdr Simulator " + snapshot.state.version);
    return;
  }
  const removing = action === "uninstall";
  const state = {
    schema: 1, version, full: options.full ?? previous?.full ?? false,
    shortcuts: options.shortcuts ?? previous?.shortcuts ?? true,
    keys: previous?.keys ?? null, files: {},
  };
  const files = removing ? {} : sources(state.full);
  const old = previous?.files ?? {};
  for (const name of new Set([...Object.keys(files), ...Object.keys(old)])) {
    const before = current(name);
    const entry = old[name];
    if (entry && hash(before) !== entry.hash) {
      if (!removing && before !== files[name]) throw new Error("Local changes in " + name + ". Back them up and restore the installed version before updating.");
      if (removing) {
        console.warn("Kept locally modified file " + name);
        continue;
      }
    }
    const original = entry ? entry.original : before;
    const body = files[name] ?? original;
    if (before !== body) changes.set(name, body);
    if (Object.hasOwn(files, name)) state.files[name] = { original, hash: hash(body) };
  }
  if (action !== "update") bindings(state, !removing && state.shortcuts, changes);
  if (!removing && previous) {
    const { rollback, ...prior } = previous;
    if (!changes.size && isDeepStrictEqual(prior, state)) {
      console.log("Herdr Simulator " + version + " is already installed.");
      return;
    }
    state.rollback = { state: prior, changes: {} };
    for (const [name, body] of changes) state.rollback.changes[name] = { before: current(name), after: hash(body) };
  }
  apply(changes, removing ? null : state);
  console.log(removing ? "Uninstalled CLI-managed files and restored prior files." :
    `Installed Herdr Simulator ${version} (${state.full ? "bundled layout" : "pane only"}) in ${home}`);
  return state;
}

export function modified(state) {
  return Object.entries(state.files).filter(([file, entry]) => hash(current(file)) !== entry.hash).map(([file]) => file);
}
