// simctl ships only with full Xcode. When xcode-select points at the Command
// Line Tools (common after Homebrew installs them first), xcrun can't find it
// even with Xcode installed, so use an installed Xcode for these commands.
// An explicit DEVELOPER_DIR wins.
import { exec } from "herdr";

export const WITH_XCODE = `if [ -z "$DEVELOPER_DIR" ] && ! [ -x "$(xcode-select -p 2>/dev/null)/usr/bin/simctl" ]; then
  for dir in /Applications/Xcode*.app/Contents/Developer "$HOME"/Applications/Xcode*.app/Contents/Developer; do
    if [ -x "$dir/usr/bin/simctl" ]; then export DEVELOPER_DIR="$dir"; break; fi
  done
fi
`;

export async function simctl(...args) {
  const r = await exec("sh", ["-c", WITH_XCODE + 'exec xcrun simctl "$@"', "sh", ...args]);
  if (r.code !== 0) {
    throw new Error(/unable to find utility "simctl"/.test(r.stderr)
      ? "Install Xcode to use iOS simulators." : r.stderr.trim() || "xcrun simctl failed");
  }
  return r.stdout;
}
