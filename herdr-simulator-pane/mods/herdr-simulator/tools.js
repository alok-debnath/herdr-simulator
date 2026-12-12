import { exec, appHome } from "herdr";

// Android SDK paths and process launching are handled by a single Node
// entry point. GUI apps on macOS often inherit a PATH without nvm.
let loginShell = false;
export async function tools(...args) {
  const script = appHome() + "/mods/herdr-simulator/device-tools.mjs";
  let result;
  if (!loginShell) {
    try { result = await exec("node", [script, ...args]); }
    catch { loginShell = true; }
  }
  if (!result) {
    try {
      result = await exec("sh", ["-c", 'exec "${SHELL:-/bin/sh}" -lic \'exec node "$@"\' node "$@"', "sh", script, ...args]);
    } catch { throw new Error("Install Node.js and make it available to Herdr."); }
  }
  if (result.code) throw new Error(result.stderr.trim().split("\n").pop() || "Simulator tools failed");
  return JSON.parse(result.stdout.trim().split("\n").pop());
}
