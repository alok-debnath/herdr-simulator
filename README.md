# Herdr Simulator

Your iOS simulator and Android emulator, live inside [Herdr](https://herdr.dev), next to your code and terminals. Android targets Linux, Windows and macOS. iOS requires macOS with Xcode.

![Herdr Simulator: the mod's rotate code, adb output, and an Android emulator streaming in the side panel](preview.png)

Pick any simulator or emulator on your machine and use it right in Herdr. Run your mobile tests and watch them tap through the app while the results print beside it.

This is a fork of [wobsoriano/herdr-sim](https://github.com/wobsoriano/herdr-sim) that adds Linux support for Android, smoother frames, real rotation, a Stop button and a few toolbar changes. See [What's different here](#whats-different-here).

## What you can do

- **See the device live.** The screen updates up to about 45 times a second, as fast as the emulator sends it, and nothing is redrawn while the screen is still.
- **Use it in place.** Click to tap, drag to swipe, scroll with your mouse or trackpad, and type with your keyboard.
- **Press its buttons.** One row above the screen holds Stop, the device picker, then Back on Android, Home, Lock, Volume and Rotate, and on iOS the on-screen keyboard.
  - **Volume** is one button: click or scroll up to raise it, right-click or scroll down to lower it. On Android its icon shows the level: muted, low, mid or high.
  - **Rotate** turns the device: on Android between portrait and landscape, on iOS a quarter turn each press. Its icon is a phone drawn the way the device is held now.
  - **Stop** shuts the device down. Click **Start device** to boot it again.
- **Switch devices.** The picker lists every iOS simulator and Android emulator on your machine, with the running ones marked green. Pick one that's off and it starts. Android emulators run without a window of their own.
- **Show two at once.** Each panel and pane has its own device, so an iPhone and an Android emulator can run side by side. A new pane starts on the device you picked last.
- **Put it where you want it.** Open it from a Simulator button in the tab bar, next to Files and Changes, or as a pane in any layout.
- **Reconnect Android.** Open the device picker and choose **Reconnect display** to refresh the stream and touch mapping while your apps keep running.
- **Fix stuck taps.** On Xcode 27, taps on a simulator sometimes stop working. Repair input in the picker fixes them. It restarts SpringBoard, so open apps close.

## Install

Ask your Herdr agent to "add the layout at github.com/alok-debnath/herdr-simulator".

From a terminal or PowerShell with Node.js on your PATH, run

```sh
git clone https://github.com/alok-debnath/herdr-simulator
cd herdr-simulator
node install.mjs
herdr-app do layout.switch --name herdr-simulator
```

The installer copies the three mods and layout into Herdr’s configuration directory and honors `HERDR_APP_HOME` and `XDG_CONFIG_HOME`. Use `node install.mjs --pane-only` to update only the simulator and screen mods.

Then add the two shortcuts in [keys.json](keys.json) to `~/.config/herdr-app/keys.json`. In Herdr, the layout and the mod are both named `herdr-simulator`.

If you only want the pane, copy `mods/herdr-simulator` and `mods/herdr-simulator-screen` and skip the rest. To add the Simulator to a layout of your own, put the `herdr-simulator` block from `layouts/herdr-simulator.json` in its `panel-body` stack and use `tabs-herdr-simulator` for its tab bar.

Install by copying, not by linking: Herdr loads a linked mod's code but not its icons.

### What you need

- **Android on Linux, macOS and Windows** needs the Android SDK with platform tools, an emulator and an AVD matching the host CPU. Install Node.js 22.15 or newer. The launcher checks `ANDROID_HOME`, then `ANDROID_SDK_ROOT`. Its defaults are `~/Android/Sdk` on Linux, `~/Library/Android/sdk` on macOS and `%LOCALAPPDATA%\Android\Sdk` on Windows. It also honors `ANDROID_AVD_HOME`.
- **iOS on macOS** needs Xcode with a simulator and Node.js with npm.

## Display modes

Open the device picker while a device is running. The readout shows the frame format, resolution when available, and frames submitted to Herdr per second. Android can also report the age of the latest submitted frame. This excludes the final decoding, drawing and monitor refresh. An idle screen may show zero updates.

- **Low latency** lets a local helper prepare images while Herdr draws the previous frame. On Linux, Android can write raw pixels to a private shared memory buffer, shown as **RGBA**. If that fails the helper switches to PNG. Android adjusts capture size after panel resizes and shares the largest requested size across viewers. When every viewer is unfocused, the helper limits low-latency updates to 24 fps.
- **Compatibility** streams image bytes through the mod. Switch by clicking **Display** if your filesystem or Herdr build has trouble showing the linked images. Other open views pick up the preference on their next connection. On a build exposing `setImage`, the simulator sends frames directly to that API.
- **Reconnect display** refreshes an Android session and its input coordinates without shutting down the emulator.

## Use it

### From the tab bar

Switch to the `herdr-simulator` layout. Click **Simulator** next to Files and Changes, or press ⌘⇧S (Super+Shift+S on Linux). Click it again to close the panel. Each space remembers whether the panel was open.

### As a pane

In any other layout, press ⌘⇧S, or run:

```sh
herdr-app do pane.split --direction right --mod herdr-simulator
```

Close it like any other pane.

## What it runs on your machine

Herdr Simulator sends nothing over the internet itself.

- For iOS it runs Xcode's simulator tools and [serve-sim](https://github.com/EvanBacon/serve-sim), which downloads from npm the first time.
- For Android it runs `adb` and the emulator from your Android SDK, plus a small helper that comes with the mod. The helper reads the emulator's screen over its local gRPC port and serves it on `127.0.0.1`.
- On Linux, Android uses a private directory in `$XDG_RUNTIME_DIR` on tmpfs. Views share the same images. The helper removes those images and their links when the last low-latency view disconnects. Without private tmpfs, the helper can use a hidden folder and hard links inside the screen mod. Compatibility mode stores recent images in that mod. A forced termination can leave images behind.
- On Android it turns on auto-rotate, so apps turn with the device.

## Limits

- Compatibility mode waits 100 ms per frame for the image cache to refresh. Low-latency mode waits once at startup. Capture, decoding and painting still take time.
- On Android, apps that lock themselves to portrait, the home screen among them, show sideways in landscape, as they would on a phone you turned.
- Volume levels are shown on Android only. On iOS the button keeps one icon.
- Tested with Herdr 0.1.21 and the Android emulator on Linux (x86_64). The Windows and macOS desktop paths still need native verification. The iOS relay has been exercised against a synthetic MJPEG server.
- The Simulator button lives in a copy of Herdr 0.1.16's tab bar. If a Herdr update changes the tab bar, this copy keeps the old one until it's updated here.
- Showing an iPhone takes about 175 MB of memory.

## Verification

Run `node --test` with Node 24. The suite includes an HTTP/2 emulator fixture, an MJPEG relay fixture, display rotation, gesture ordering, startup, SDK paths and cleanup. CI runs the portable suite on Linux, macOS and Windows. A native smoke test should include switching modes, resizing the panel, rotating during a drag, reconnecting, and closing the last viewer.

In a Linux headless Herdr 0.1.21 window with a read-only Pixel 6 emulator, the median time from a synthetic mouse press to Android’s visible touch marker was **53.5 ms** using shared RGBA and **154 ms** in compatibility mode. Each mode had eight presses. The test sampled the window’s pixels, excluding physical display scanout. App-specific transitions can take longer.

## What's different here

Changes from [wobsoriano/herdr-sim](https://github.com/wobsoriano/herdr-sim):

- **Android on Linux.** The SDK falls back to `~/Android/Sdk`, the helper finds the running emulator under `$XDG_RUNTIME_DIR/avd/running`, and iOS is only listed on macOS, so a missing `xcrun` doesn't hide the Android devices.
- **Android frames show.** The helper used Node's `http` server, whose chunked encoding put chunk sizes inside every frame, so no frame was a valid image. It now writes the stream to the socket directly.
- **Smoother and lighter.** A still screen sends nothing (identical frames are skipped), and slow viewers keep only the latest pending frame. Herdr builds with `setImage` use memory directly. The file fallback waits 100 ms for the image cache to refresh.
- **Native-speed input on Android.** Taps, drags, keys and the wheel go to the emulator over its own gRPC connection, about 0.3 ms each, instead of starting an `adb` process per event (about 16 ms). Drags follow the pointer, and Ctrl and Alt combinations reach the device.
- **Real rotation on Android.** Rotate turns the emulator itself, so frames come the right way up and sharp both ways at a resolution chosen for the panel. Taps land where you point, in portrait-locked apps too.
- **Stop button**, **one Volume button** with a level icon, and a **Rotate icon** that shows the orientation.
- **More room for the screen.** One 32px row for the picker and buttons, thinner padding and bezel, and a 410px panel.
- **Tab bar rebuilt** from Herdr 0.1.16's, so tab titles and wheel scrolling match current Herdr.

## Working on it

Make changes in this repo, then copy them into Herdr, which reloads them:

```sh
./sync.sh          # repo -> Herdr, then herdr-app check each mod
./sync.sh --pull   # Herdr -> repo, for a change made in Herdr's copy
./sync.sh --dry    # show what would change, change nothing
```

It never touches the files Herdr writes into each mod folder or the screen frames.

## License

MIT, see [LICENSE](LICENSE). The tab bar in `mods/tabs-herdr-simulator` is adapted from Herdr's own and keeps Herdr's Apache-2.0 license, in `mods/tabs-herdr-simulator/LICENSE`. The icons are from [Lucide](https://lucide.dev) under the ISC license, except the Android icon and the two phone icons for Rotate, which were drawn for this mod in Lucide's style.
