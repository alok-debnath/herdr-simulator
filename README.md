# Herdr Simulator

Run an Android emulator or iOS simulator beside your terminals in [Herdr Desktop](https://herdr.dev). Click to tap, drag to swipe, scroll with a mouse or trackpad, and type into the focused device. Open a second pane to compare devices side by side.

![Android emulator running in the Herdr side panel beside code and terminal output](preview.png)

This fork of [wobsoriano/herdr-sim](https://github.com/wobsoriano/herdr-sim) adds a cross-platform Android launcher, low-latency display modes, and touch mapping that follows the displayed frame’s rotation. It works with stock Herdr.

## Quick install

Open Herdr Desktop. With **Node.js 22.15+ and Git** on your PATH, run this in a terminal or PowerShell.

```sh
npx --allow-git=root --yes github:alok-debnath/herdr-simulator install
```

Choose **1** to keep your current layout and open a simulator pane, or **2** for the bundled layout with a **Simulator** tab next to Files and Changes. The installer asks before opening a pane or switching layouts. It adds missing `cmd-shift-s` bindings and keeps existing shortcuts. The command runs the [CLI](cli.mjs) directly from GitHub. The Git permission applies only to this invocation.

For a noninteractive install, append `--pane-only` or `--layout`. Add `--open` to open the view immediately or `--no-shortcuts` to skip adding bindings. With no terminal attached, a fresh install defaults to pane only.

## Requirements

Install **Node.js 22.15 or newer** and make sure Herdr can find it on your PATH. Node 24 is recommended for development.

| Desktop | Devices | Default Android SDK directory |
| --- | --- | --- |
| Linux | Android | `~/Android/Sdk` |
| macOS | Android and iOS | `~/Library/Android/sdk` |
| Windows | Android | `%LOCALAPPDATA%\Android\Sdk` |

For Android, install the SDK platform tools and emulator, then create a virtual device in Android Studio with a system image matching your CPU. The launcher checks `ANDROID_HOME` and `ANDROID_SDK_ROOT` before using the default directory. It also honors `ANDROID_AVD_HOME` for virtual devices.

For iOS, install Xcode, a simulator runtime and npm. The first launch downloads [serve-sim](https://github.com/EvanBacon/serve-sim) through npm. If `xcode-select` points at the Command Line Tools, the mod uses the Xcode in `/Applications`; set `DEVELOPER_DIR` to choose another.

## Manage the simulator

Use the same command with a different action. These commands work from any directory.

```sh
npx --allow-git=root --yes github:alok-debnath/herdr-simulator doctor
npx --allow-git=root --yes github:alok-debnath/herdr-simulator update
npx --allow-git=root --yes github:alok-debnath/herdr-simulator rollback
npx --allow-git=root --yes github:alok-debnath/herdr-simulator uninstall
```

| Action | Effect |
| --- | --- |
| `doctor` | Checks Herdr, Android tools, available devices, Xcode on macOS and managed file integrity. |
| `update` | Applies the downloaded package with your existing installation mode and shortcuts. Stops before overwriting edited files. |
| `rollback` | Restores the previous update or mode change. One rollback is stored. Repeating an unchanged update preserves it. |
| `uninstall` | Removes CLI additions and restores files that predated installation. Keeps user edits, unrelated files and runtime data. Switch away from the bundled layout first. |

Run `install` again to change modes. If you previously used the manual installer, run `install` once to start managing that copy. The CLI saves a backup of the prior files, so uninstalling later restores the manual installation. Back up any customizations to the bundled layout before the first managed install.

The CLI uses `~/.config/herdr-app` by default and honors `HERDR_APP_HOME` and `XDG_CONFIG_HOME`. Keep `.herdr-simulator/install.json` inside that directory for rollback and restoration. To pin a version, replace the GitHub argument with `"github:alok-debnath/herdr-simulator#v1.1.0"`.

### Open the view later

With the [shortcut bindings](keys.json) installed, `cmd-shift-s` toggles the panel in the bundled layout and opens a pane in other layouts. You can also run either command while Herdr is open.

```sh
herdr-app do pane.split --direction right --mod herdr-simulator
herdr-app do layout.switch --name herdr-simulator
```

The second command requires the bundled layout. For a custom layout, see [RECIPE.md](RECIPE.md).

### From a local checkout

```sh
git clone https://github.com/alok-debnath/herdr-simulator
cd herdr-simulator
node cli.mjs install
```

To update from this checkout, run `git pull --ff-only`, then `node cli.mjs update`. The CLI always applies files from the package you run. The original `node install.mjs` and `node install.mjs --pane-only` commands remain available for unmanaged copies without shortcut setup or rollback.

## Controls

Choose a device from the picker. A green dot marks a running device. Selecting a stopped device boots it. Android starts without a separate emulator window. Each view remembers its own selection.

| Control | Action |
| --- | --- |
| Back | Navigate back on Android |
| Home and Lock | Send the corresponding device button |
| Volume | Click or scroll up to raise volume. Right-click or scroll down to lower it. Android shows the current level. |
| Rotate | Switch Android between portrait and landscape or turn iOS a quarter turn |
| Keyboard | Toggle the iOS software keyboard |
| Stop | Shut down the device for all views. Choose **Start device** to boot it again. |

Closing the panel pauses its stream and leaves the device running. Android auto-rotate is enabled when the simulator connects. Portrait-locked apps can appear sideways in landscape.

## Performance and display modes

Open the device picker during a session to see the image format, resolution when available, and frames submitted to Herdr per second. **Idle** means no new frames were submitted during the last sample. The Android millisecond figure measures frame age at submission. Final decoding, painting and monitor refresh happen afterward.

- **Low latency** prepares the next image while Herdr displays the previous one. It relies on how Herdr refreshes changed image files, which Herdr does not document. It therefore turns on by itself only on Herdr versions that passed the [display bench](#development) (0.1.21 so far); the picker then shows **Low latency · auto**. On other versions the view starts in **Compatibility · auto**. Click **Display** to try Low latency anyway. Clicking back to the automatic choice clears your preference, so a later update can change the default again.
- **RGBA** indicates shared-memory capture on Linux. Android falls back to **PNG** when shared memory is unavailable or a connected viewer requires the direct stream. **PNG (fallback)** means Low latency was requested but the helper could not share frames; its reason is in `herdr-simulator-<port>.log` in your temp folder. iOS uses **MJPEG**.
- **Compatibility** adds a 100 ms delay before showing each file so Herdr can refresh its image cache. Builds exposing `setImage` use that API directly and omit the switch.
- **Hidden views pause.** When the panel closes, shows another tab or the window is hidden, an Android view keeps its connection and asks the helper to stop capturing. Showing it again resumes in about one frame, with the last picture still up instead of a reconnect.
- Android adapts capture resolution to the largest connected view and targets up to 60 updates per second. When Herdr is unfocused it limits updates to 24; pressing or scrolling the screen restores 60 at once.
- One helper per emulator serves every Herdr home on the machine (for example a second install or a test sandbox), each with its own frame slots. Two running instances of the same virtual device (`-read-only`) appear as separate devices, such as **Pixel 6 (5580)**.

### Measured touch response

In an isolated Linux Herdr 0.1.21 window with a read-only Pixel 6 emulator, the median time from a synthetic mouse press to Android’s visible touch marker was **53.5 ms with shared RGBA** and **154 ms in Compatibility**. Each mode had eight presses. The test sampled window pixels and excluded physical monitor scanout. Results vary with load: with a second emulator streaming at the same time, both the previous and current release measured 86 ms. App transitions can take longer.

## Troubleshooting

| Symptom | What to try |
| --- | --- |
| No Android devices | Check the SDK path and create an AVD in Android Studio. Run `node mods/herdr-simulator/device-tools.mjs list` from the repo to inspect discovery. |
| No iOS devices | Open the picker: it shows why iOS is missing. Install Xcode and an iOS runtime, then run `doctor`. |
| Android is still starting | The mod waits up to 45 seconds for display dimensions. If **Retry now** appears, check the emulator with `adb devices` and retry. |
| Android taps land in the wrong place | Choose **Reconnect display** to refresh the stream and touch coordinates while keeping apps open. |
| Picture freezes, flickers or tears | Switch **Display** to **Compatibility** in the picker. |
| The view reloads or shows **Starting…** unexpectedly | Each view records why it left the live picture in `data/herdr-simulator/events.log` inside Herdr's home: `tail ~/.config/herdr-app/data/herdr-simulator/events.log`. Include it when reporting a bug. |
| Picker shows **PNG (fallback)** | Shared frames failed; see `herdr-simulator-<port>.log` in your temp folder (port is 27000 + the emulator's console port). |
| iOS taps stop working | Choose **Repair input** on a running simulator. This restarts SpringBoard and closes open apps. |

## Local data

Screen and input traffic stays on the local machine. Android views share a helper on `127.0.0.1`. Where available, Linux uses private tmpfs storage under `$XDG_RUNTIME_DIR` and macOS uses the private per-user temp folder. Other setups can use a hidden directory and hard links inside the screen mod. Helpers clean up their slots on normal disconnect. Compatibility mode and forced shutdowns can leave recent screen images in `mods/herdr-simulator-screen`.

## Development

Run `node --test` with Node 24. Run `scripts/bench/run.sh` (Linux; needs weston, uv and node) after each Herdr update: it starts a throwaway headless Herdr, streams numbered frames through both display modes, and once more through Low latency with the view receiving frames in bursts (as while you tap and drag), and checks every pixel for stale, backward or blank frames. Add a version to `TESTED_HERDR` in `mods/herdr-simulator/display-mode.js` only after it passes. Installer tests use temporary Herdr homes. The [CI workflow](.github/workflows/simulator.yml) runs the portable tests on Linux, macOS and Windows. Tests exercise Android gRPC and iOS MJPEG fixtures, startup, SDK discovery, rotation, input ordering and cleanup. Live desktop testing has covered Linux x86-64 with Herdr 0.1.21. Native macOS and Windows desktop verification is still pending.

For a manual smoke test, switch modes, resize the panel, rotate during a drag, reconnect and close the last viewer. The bundled tab bar is based on Herdr 0.1.16 and may need updates when Herdr changes its tab bar.

On Unix, `./sync.sh` mirrors the mods and layout into Herdr and runs its mod checker. `./sync.sh --pull` reverses the direction. Both use `rsync --delete` for mod folders, so preview with `--dry` before syncing. Generated declarations and runtime frames are excluded.

`herdr-simulator-pane/` is the pane-only folder the Herdr gallery lists under Mods. It is generated from the root mods, `RECIPE.md` and `keys.json`; run `node scripts/gallery.mjs` after changing them. The tests fail while it is out of date.

## License

MIT, see [LICENSE](LICENSE). The tab bar in `mods/tabs-herdr-simulator` is adapted from Herdr's own and keeps Herdr's Apache-2.0 license, in `mods/tabs-herdr-simulator/LICENSE`. The icons are from [Lucide](https://lucide.dev) under the ISC license, except the Android icon and the two phone icons for Rotate, which were drawn for this mod in Lucide's style.
