# Herdr Simulator

Run an Android emulator or iOS simulator beside your terminals in [Herdr Desktop](https://herdr.dev). Click to tap, drag to swipe, scroll with a mouse or trackpad, and type into the focused device. Open a second pane to compare devices side by side.

![Android emulator running in the Herdr side panel beside code and terminal output](preview.png)

This fork of [wobsoriano/herdr-sim](https://github.com/wobsoriano/herdr-sim) adds a cross-platform Android launcher, low-latency display modes, and touch mapping that follows the displayed frame’s rotation. It works with stock Herdr.

## Requirements

Install **Node.js 22.15 or newer** and make sure Herdr can find it on your PATH. Node 24 is recommended for development.

| Desktop | Devices | Default Android SDK directory |
| --- | --- | --- |
| Linux | Android | `~/Android/Sdk` |
| macOS | Android and iOS | `~/Library/Android/sdk` |
| Windows | Android | `%LOCALAPPDATA%\Android\Sdk` |

For Android, install the SDK platform tools and emulator, then create a virtual device in Android Studio with a system image matching your CPU. The launcher checks `ANDROID_HOME` and `ANDROID_SDK_ROOT` before using the default directory. It also honors `ANDROID_AVD_HOME` for virtual devices.

For iOS, install Xcode, a simulator runtime and npm. The first launch downloads [serve-sim](https://github.com/EvanBacon/serve-sim) through npm.

## Install

Open Herdr Desktop. In a terminal or PowerShell, clone the repository and choose one of the two installation options below.

```sh
git clone https://github.com/alok-debnath/herdr-simulator
cd herdr-simulator
```

### Keep your current layout

```sh
node install.mjs --pane-only
herdr-app do pane.split --direction right --mod herdr-simulator
```

This installs just the simulator and screen mods. Run the second command again to open another pane.

### Add a Simulator button to the tab bar

```sh
node install.mjs
herdr-app do layout.switch --name herdr-simulator
```

Click **Simulator** next to Files and Changes to toggle the panel. Each space remembers whether its panel was open. The full installer also copies the custom tab bar and `herdr-simulator` layout. To integrate the panel into a custom layout, see [RECIPE.md](RECIPE.md).

**Optional shortcut.** Merge the entries in [keys.json](keys.json) into your existing Herdr `keys.json`. With those bindings, `cmd-shift-s` toggles the panel in the bundled layout and opens a pane in other layouts. The installer leaves your shortcuts and settings alone.

### Update

From the repository directory, run `git pull --ff-only`, then repeat the same install command. Use `node install.mjs --pane-only` to preserve any local changes to the tab bar or layout. The installer defaults to `~/.config/herdr-app` and honors `HERDR_APP_HOME` and `XDG_CONFIG_HOME`. If an existing Android helper is still running the previous version, close all views of that emulator for a few seconds and reopen them.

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

- **Low latency** prepares the next image while Herdr displays the previous one. Android adapts capture resolution to the largest connected view. The helper targets up to 60 updates per second and limits updates to 24 when every Android viewer is unfocused. Actual rates depend on the device and desktop.
- **RGBA** indicates shared-memory capture on Linux. Android falls back to **PNG** when shared memory is unavailable or a connected viewer requires the direct stream. iOS uses **MJPEG**.
- **Compatibility** adds a 100 ms delay before showing each file so Herdr can refresh its image cache. Click **Display** to switch modes. Other views use the preference the next time they connect. Builds exposing `setImage` use that API directly and omit the switch.

### Measured touch response

In an isolated Linux Herdr 0.1.21 window with a read-only Pixel 6 emulator, the median time from a synthetic mouse press to Android’s visible touch marker was **53.5 ms with shared RGBA** and **154 ms in Compatibility**. Each mode had eight presses. The test sampled window pixels and excluded physical monitor scanout. App transitions can take longer.

## Troubleshooting

| Symptom | What to try |
| --- | --- |
| No Android devices | Check the SDK path and create an AVD in Android Studio. Run `node mods/herdr-simulator/device-tools.mjs list` from the repo to inspect discovery. |
| Android is still starting | The mod waits up to 45 seconds for display dimensions. If **Retry now** appears, check the emulator with `adb devices` and retry. |
| Android taps land in the wrong place | Choose **Reconnect display** to refresh the stream and touch coordinates while keeping apps open. |
| Picture freezes, flickers or tears | Switch **Display** to **Compatibility** in the picker. |
| iOS taps stop working | Choose **Repair input** on a running simulator. This restarts SpringBoard and closes open apps. |

## Local data

Screen and input traffic stays on the local machine. Android views share a helper on `127.0.0.1`. Where available, Linux uses private tmpfs storage under `$XDG_RUNTIME_DIR`. Other setups can use a hidden directory and hard links inside the screen mod. Helpers clean up their slots on normal disconnect. Compatibility mode and forced shutdowns can leave recent screen images in `mods/herdr-simulator-screen`.

## Development

Run `node --test` with Node 24. The [CI workflow](.github/workflows/simulator.yml) runs the portable tests on Linux, macOS and Windows. Tests exercise Android gRPC and iOS MJPEG fixtures, startup, SDK discovery, rotation, input ordering and cleanup. Live desktop testing has covered Linux x86-64 with Herdr 0.1.21. Native macOS and Windows desktop verification is still pending.

For a manual smoke test, switch modes, resize the panel, rotate during a drag, reconnect and close the last viewer. The bundled tab bar is based on Herdr 0.1.16 and may need updates when Herdr changes its tab bar.

On Unix, `./sync.sh` mirrors the mods and layout into Herdr and runs its mod checker. `./sync.sh --pull` reverses the direction. Both use `rsync --delete` for mod folders, so preview with `--dry` before syncing. Generated declarations and runtime frames are excluded.

## License

MIT, see [LICENSE](LICENSE). The tab bar in `mods/tabs-herdr-simulator` is adapted from Herdr's own and keeps Herdr's Apache-2.0 license, in `mods/tabs-herdr-simulator/LICENSE`. The icons are from [Lucide](https://lucide.dev) under the ISC license, except the Android icon and the two phone icons for Rotate, which were drawn for this mod in Lucide's style.
