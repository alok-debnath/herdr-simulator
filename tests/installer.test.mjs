import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const main = "mods/herdr-simulator/main.js";
const layout = "layouts/herdr-simulator.json";
const manifest = ".herdr-simulator/install.json";
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "sim cli "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "Herdr Home");
  const repo = join(root, "source");
  for (const name of ["mods", "layouts", "package.json", "keys.json", "cli.mjs", "installer.mjs"]) {
    cpSync(fileURLToPath(new URL("../" + name, import.meta.url)), join(repo, name), {
      recursive: true, filter: (file) => !/\.jpg$|\.frames-/.test(file),
    });
  }
  function run(...args) {
    return spawnSync(process.execPath, [join(repo, "cli.mjs"), ...args], {
      env: { ...process.env, HERDR_APP_HOME: home, ANDROID_HOME: root, PATH: root },
      encoding: "utf8", timeout: 10000,
    });
  }
  function ok(...args) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
  }
  function put(name, body) {
    mkdirSync(dirname(join(home, name)), { recursive: true });
    writeFileSync(join(home, name), body);
  }
  const read = (name) => readFileSync(join(home, name), "utf8");
  const has = (name) => existsSync(join(home, name));
  return { repo, ok, run, put, read, has };
}

test("default pane install, repeat, layout upgrade, rollback and uninstall", (t) => {
  const { ok, has, put, read } = fixture(t);
  put(main, "manual version");
  put("keys.json", '{"global":{"cmd-shift-s":"custom"}}\n');
  ok("install", "--yes");
  assert.ok(has("mods/herdr-simulator-screen/main.js"));
  assert.ok(!has(layout));
  assert.equal(JSON.parse(read("keys.json")).global["cmd-shift-s"], "custom");
  ok("install", "--layout");
  assert.ok(has(layout));
  assert.ok(JSON.parse(read("keys.json"))["layout:herdr-simulator"]);
  ok("update");
  ok("rollback");
  assert.ok(!has(layout));
  assert.equal(read("keys.json"), '{"global":{"cmd-shift-s":"custom"}}\n');
  ok("uninstall");
  assert.equal(read(main), "manual version");
  assert.ok(!has(manifest));
});

test("updating from a different release preserves unrelated keys, preferences and files", (t) => {
  const { repo, ok, read, put, has } = fixture(t);
  ok("install", "--layout", "--no-shortcuts");
  const old = read(main);
  put("mods/herdr-simulator/notes.txt", "notes");
  put("keys.json", '{"global":{"alt-a":"mine"}}');
  writeFileSync(join(repo, main), "new code");
  writeFileSync(join(repo, "package.json"), '{"version":"2.0.0"}');
  ok("update");
  assert.equal(read(main), "new code");
  assert.equal(JSON.parse(read(manifest)).version, "2.0.0");
  assert.ok(has(layout));
  ok("rollback");
  assert.equal(read(main), old);
  ok("uninstall");
  assert.equal(read("mods/herdr-simulator/notes.txt"), "notes");
  assert.equal(read("keys.json"), '{"global":{"alt-a":"mine"}}');
});

test("protection for edits made after installation", (t) => {
  const { ok, run, has, put, read } = fixture(t);
  ok("install", "--layout");
  put(main, "locally modified");
  put("keys.json", JSON.stringify({ ...JSON.parse(read("keys.json")), global: { "cmd-shift-s": "new action" } }));
  assert.equal(run("update").status, 1);
  ok("uninstall");
  assert.equal(read(main), "locally modified");
  assert.deepEqual(JSON.parse(read("keys.json")), { global: { "cmd-shift-s": "new action" } });
  assert.ok(!has(layout));
});

test("doctor and invalid commands leave the home untouched", (t) => {
  const { run, has } = fixture(t);
  assert.equal(run("doctor").status, 1);
  assert.equal(run("install", "--pane-only", "--layout").status, 1);
  assert.equal(run("uninstall").status, 1);
  assert.ok(!has(manifest));
  assert.ok(!has(main));
});

test("unrecognized keys format stays byte-for-byte intact", (t) => {
  const { ok, put, read } = fixture(t);
  put("keys.json", "// local file");
  ok("install", "--layout");
  ok("uninstall");
  assert.equal(read("keys.json"), "// local file");
});
