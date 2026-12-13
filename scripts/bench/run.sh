#!/usr/bin/env bash
# Checks the simulator's display path against the installed Herdr, without
# touching your own window, home or terminals. Linux only. Needs weston,
# uv (for python-xlib) and node. It starts a headless Weston with Xwayland, a
# throwaway Herdr home and core, installs the pane mods there, then streams
# 160 numbered frames through Low latency and Compatibility mode and reads
# the pixels back. A third pass ("behind") runs Low latency at 60 fps while
# the view gets its frames in 100 ms bursts, as when it is busy with input,
# with frames as slow to decode as a real screen.
#
#   scripts/bench/run.sh            # prints results; exit 1 if Low latency fails
#
# BENCH_KEEP=1 keeps the logs and a screenshot per mode.
#
# Pass: no backward or blank frames and the final frame shown. Add the Herdr
# version to TESTED_HERDR in mods/herdr-simulator/display-mode.js only then.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
root=$(mktemp -d "${TMPDIR:-/tmp}/herdr-bench.XXXXXX")
export HERDR_APP_HOME=$root/home XDG_STATE_HOME=$root/state HC_SESSION=herdr-bench-$$ HERDR_APP_NO_SOUND=1
app=${HERDR_APP_BIN:-herdr-app}
cleanup() {
  [[ -n ${app_pid:-} ]] && kill "$app_pid" 2>/dev/null || true
  hc server stop >/dev/null 2>&1 || true
  [[ -n ${weston_pid:-} ]] && kill "$weston_pid" 2>/dev/null || true
  if [[ -n ${BENCH_KEEP:-} ]]; then echo "Kept logs and screenshots in $root" >&2; else rm -rf "$root"; fi
}
trap cleanup EXIT

weston --backend=headless --xwayland --socket="herdr-bench-$$" --width=900 --height=1000 --log="$root/weston.log" >/dev/null 2>&1 &
weston_pid=$!
for _ in $(seq 50); do
  display=$(grep -o 'xserver listening on display :[0-9]*' "$root/weston.log" 2>/dev/null | grep -o ':[0-9]*$' || true)
  [[ -n $display ]] && break
  sleep 0.1
done
[[ -n ${display:-} ]] || { echo "weston did not start; see $root/weston.log" >&2; exit 2; }
export DISPLAY=$display

mkdir -p "$HERDR_APP_HOME/layouts"
# Skip the first-run welcome, which would cover the view.
echo '{"frame.welcomed":"skipped"}' > "$HERDR_APP_HOME/shared.json"
node "$repo/cli.mjs" install --pane-only --no-shortcuts --yes >/dev/null
port=$((38000 + RANDOM % 1000))
# One port per mode: a view keeps running after its layout is switched away.
modes=(fast compatible behind)
port_of() { case $1 in fast) echo "$port" ;; compatible) echo $((port + 1)) ;; *) echo $((port + 2)) ;; esac; }
display_of() { [[ $1 == compatible ]] && echo compatible || echo fast; }
for mode in "${modes[@]}"; do
  printf '{"id":"root","type":"column","children":[{"id":"view","type":"block","content":{"mod":"herdr-simulator","props":{"frames":"bench-%s","bench":{"port":%d,"group":"%s","mode":"%s"}}}}]}\n' \
    "$mode" "$(port_of "$mode")" "$(port_of "$mode")" "$(display_of "$mode")" > "$HERDR_APP_HOME/layouts/bench-$mode.json"
done
WAYLAND_DISPLAY= setsid "$app" >"$root/app.log" 2>&1 </dev/null &
app_pid=$!
for _ in $(seq 100); do "$app" status >/dev/null 2>&1 && break; sleep 0.2; done
version=$("$app" --version | awk '{print $2}')

fail=0
for mode in "${modes[@]}"; do
  "$app" do layout.switch --name "bench-$mode" >/dev/null
  if [[ $mode == behind ]]; then interval=16 stall=100; else interval=25 stall=0; fi
  BENCH_NOISE=$([[ $mode == behind ]] && echo 1) BENCH_STALL=$stall node "$here/frames.mjs" "$(port_of "$mode")" "$(port_of "$mode")" "$interval" "$root/sent-$mode" &
  server=$!
  ( sleep 3; import -display "$DISPLAY" -window Herdr "$root/shot-$mode.png" 2>/dev/null || true ) &
  uv run -q --with python-xlib python "$here/sample.py" 8.5 >"$root/seen-$mode"
  wait "$server" || true
  result=$(node "$here/analyze.mjs" "$root/sent-$mode" "$root/seen-$mode")
  echo "Herdr $version $mode: $result"
  # Bursts show fewer frames by design; what matters is order and the end.
  least=$([[ $mode == behind ]] && echo 10 || echo 80)
  if [[ $mode != compatible ]] && ! node -e 'const r=JSON.parse(process.argv[1]); process.exit(r.backwards||r.blanks||r.final!==160||r.shown<+process.argv[2]?1:0)' "$result" "$least"; then
    fail=1
  fi
done
if (( fail )); then
  echo "Low latency is NOT safe on Herdr $version. Keep it out of TESTED_HERDR." >&2
  exit 1
fi
echo "Low latency passed on Herdr $version. If it is not yet listed, add it to TESTED_HERDR in mods/herdr-simulator/display-mode.js."
