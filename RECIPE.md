# Herdr Simulator

<!-- layout-only -->
Herdr's main window with a live phone in it: a **Simulator** button after Files
and Changes opens the picked iOS simulator or Android emulator in the
right-hand panel, where the person taps, swipes and types on it while their
code and tests run beside it. The same view opens as a pane in any layout.
Android targets Linux, macOS and Windows. The iOS simulator runs on macOS.
On Linux, Android frames travel through shared memory: a click shows on
screen in about 54 ms.

<!-- /layout-only -->
<!-- pane-only
A live phone in a Herdr pane, in any layout. Open it beside your code and
tests, then tap, swipe, scroll and type on the picked Android emulator or iOS
simulator. Open a second pane to show another device. Android targets Linux,
macOS and Windows. The iOS simulator runs on macOS. On Linux, Android frames
travel through shared memory: a click shows on screen in about 54 ms.

-->
![Herdr Simulator](preview.png)

<!-- layout-only -->
For installation, requirements and troubleshooting, see the [README](README.md). The CLI adds the [key bindings](keys.json) unless they conflict with existing ones or you pass `--no-shortcuts`.
<!-- /layout-only -->
<!-- pane-only
This is the pane-only build of [Herdr Simulator](../README.md). The full
project also ships a layout with a **Simulator** tab; see the
[full recipe](../RECIPE.md). Merge [keys.json](keys.json) into yours for
`cmd-shift-s`, asking before replacing a key already in use.
-->

## What you see

<!-- layout-only -->
- **Everything of Herdr's `main` layout** (sidebar, tab bar, panes, status
  bar), with one more button in the tab bar: **Simulator**, a 14px
  `smartphone` icon and the label, after Files and Changes, styled like them
  (26px tall, 6px radius, `selected` background while its panel shows).
- **The panel** (410px wide by default, 280 to 900px) shows the `herdr-simulator`
  view, top to bottom, with 8px padding and an 8px gap:
<!-- /layout-only -->
<!-- pane-only
- **The view** fills its pane, top to bottom, with 8px padding and an 8px gap:
-->
  - **One 32px row** holds Stop, the device selector and the device controls.
    The selector shows a 7px status dot, the device name and a dropdown icon.
    At 420px and wider it includes the OS. With no selection it reads `Devices`.
    Android adds Back before Home. Both platforms show Home, Lock, Volume
    and Rotate. iOS adds Keyboard. Device controls are disabled until live.
  - **Volume's icon is the device's level** on Android: `volume-x` muted (0),
    `volume` up to a third, `volume-1` up to two thirds, `volume-2` above;
    the tooltip reads `Volume 7/15: click or scroll up to raise, right-click
    or scroll down to lower` (or `Volume muted: …`). On iOS it stays
    `volume-2` with `Volume: …`.
  - **Rotate's icon is a phone the way the device is held**: `phone-portrait`
    (an upright phone, arrow at the top right) or `phone-landscape` (a phone
    on its side, arrow at the top left), from the frame's aspect. Tooltip
    `Rotate to landscape` or `Rotate to portrait`. Both icons are drawn for
    this mod in Lucide's style (24 box, stroke 2, round caps).
  - **The phone**, centered in the rest: a `#1c1c1e` bezel with a 1px
    `#3a3a3c` border and 5px padding around the screen. The screen keeps the
    frame's aspect ratio, fills the height or width it can, and has corners
    of 5.5% on Android or 13% on iOS of its shorter side (bezel corners 5px more), so landscape
    keeps a phone's corners.
- **Startup** shows a device icon and steady loading message. The Android
  helper waits up to 45 seconds for physical display dimensions before
  offering Retry. An offline device has a Start button.
- **Display settings** in the picker show the frame format, size when known,
  submission rate, and recent frame age when the emulator supplies a timestamp.
  `PNG (fallback)` marks a view that asked for shared frames and got bytes.
  **Display** reads `Low latency` or `Compatibility`, with ` · auto` while no
  choice is saved; clicking toggles it.
  Android has Reconnect display.
- **The device menu** drops from the row over the view (8px radius,
  `popover` background, `border` border, medium shadow): an 11px `dim` heading
  per platform, Android first, then iOS (macOS only); per device a 15px
  `android` or `apple` icon, the 13px name, a 7px `ansi2` dot when it's
  running (or `booting`), an 11px `dim` OS line, and a 14px check on the
  selected one (`selected` background). Images the machine can't run show at
  half opacity with `x86 image, can't run on this machine` and can't be
  picked. With no devices: `No simulators or emulators. Create one in Android
  Studio.` For a running iOS simulator, a divider and **Repair input** with
  `restarts SpringBoard` on the right close the menu.

## How it behaves

<!-- layout-only -->
- **Simulator button / ⌘⇧S** (in the `herdr-simulator` layout): opens the panel on
  `herdr-simulator`, or closes it when it already shows it. Like Files and Changes, the
  panel's state is remembered per space.
- **⌘⇧S in any other layout** splits the focused pane with a `herdr-simulator` pane.
  (`cmd` is Super on Linux.)
- **While the panel is closed** or showing Files or Changes, its view stops
  streaming and reconnects when shown again. Panes cannot detect inactive
  tabs. All views pause when Herdr reports the whole window hidden.
<!-- /layout-only -->
<!-- pane-only
- **⌘⇧S** (the `global` binding in `keys.json`; `cmd` is Super on Linux)
  splits the focused pane with a `herdr-simulator` pane.
- **Panes always stream** while open, since a pane can't tell whether its
  tab shows. All views pause when Herdr reports the whole window hidden.
-->
- **A hidden Android view pauses**: it keeps its connection and sends
  `VIEW <width> 0`; the helper stops capturing until the view sends a rate
  again, so showing it resumes in about one frame with the last picture up.
  iOS views close their stream while hidden.
- **Picking a device** changes only that view. Each view (the panel, each
  pane) keeps its own choice in shared state; a view with none shows the
  device picked last anywhere at the moment it opened. A shut-down one boots:
  iOS with `simctl boot`, Android with the emulator, headless (`-no-window
  -no-audio`). With nothing picked, the first running device shows.
- **Stop** ends the stream, then shuts the device down: Android with
  `adb -s <serial> emu kill`, iOS with `simctl shutdown` (after killing its
  serve-sim). The view shows `Stopping …` until the list stops calling it
  booted, then shows `… is off.` and a **Start device** button. Stop is disabled
  while no device runs.
- **Volume**: click or wheel up presses volume up, right-click or wheel down
  volume down; a mouse wheel is one step per line, a touchpad one per 20px.
  On Android the level is read after every press, when the stream starts,
  and every 5 seconds while live (changes made on the device show too), with
  `cmd media_session volume --stream 3 --get`. Android's first press after a
  pause only shows its volume panel.
- **Rotate** on Android turns the emulator itself (`adb emu rotate`, a
  quarter turn each), with `accelerometer_rotation` set to 1 so apps follow
  it: from portrait one turn to landscape, from any other way up as many
  turns as bring it back to portrait. On iOS it is serve-sim's rotation
  (Simulator.app's Rotate Left order).
- **On the screen**: press, drag and release are one finger (begin, move, end),
  in fractions of the screen; the scroll wheel scrolls; keys go to the device
  while the view has focus (it takes focus on a click), with their modifiers.
  The toolbar buttons press the device's buttons.
- **Repair input** (iOS) runs `serve-sim repair-input`, then restarts the
  stream; for when taps do nothing because Xcode's Device Hub took input.

## Built from

<!-- layout-only -->
- **Layout** `layouts/herdr-simulator.json`: a clone of Herdr 0.1.16's `main`.
  `tabs` uses `tabs-herdr-simulator`; the `panel` column is 410px; the `panel-body`
  stack holds `files`, `changes` and a third block `{ "id": "herdr-simulator",
  "content": { "mod": "herdr-simulator", "props": { "frames": "panel" } } }`.
- **`mods/tabs-herdr-simulator`**: Herdr 0.1.16's `tabs` mod cloned (`mod.clone`),
  with `nextCommand` imported, `"herdr-simulator"` appended to the enabled panels,
  the Simulator `panelButton` after Changes, and a `togglePanel(id)` the
  buttons and a `nextCommand()` loop started in `init` share (so
  `"tabs-herdr-simulator.herdr-simulator"` in `keys.json` toggles it).
<!-- /layout-only -->
- **`mods/herdr-simulator`** (`"focusable": true`): `main.js` (the view: session
  loop, frame display, input, render), `devices.js` (device list per
  platform), `multipart.js` (frame stream parsing), `display-mode.js`,
  `events.js` (the event log in `data/herdr-simulator/events.log`),
  `serve-sim.js` (iOS), `android.js` (Android input, rotation, volume and
  helper start), `android-stream.mjs` (the Android frame helper),
  `device-tools.mjs` (SDK discovery and process launching), `icons/`.
  - **Recovery**: an Android stream that ends for any reason marks the
    session stale; the next pass reconnects through the helper launcher,
    which restarts a helper that went away. The helper itself restarts a
    screenshot stream the emulator ended, and exits only after 5 failures
    in 10 s.
  - A session is `{ device, input, host, port, path }`: a multipart stream of
    frames on localhost plus an input object with `touch`, `key`, `button`,
    `hid`, `scroll`, `rotate` (and `softwareKeyboard` on iOS; `volume` and
    `orient` on Android). One `stream()` reader handles both platforms.
  - Each platform in `PLATFORMS` has `list`, `boot`, `stop` and `start`. iOS
    is listed only when `window().platform` is `macos`.
  - **iOS**: `serve-sim@0.1.49` through `$SHELL -lic 'npx --yes …'` with
    `SERVE_SIM_DISABLE_DEVICE_HUB_KEYBOARD=1`; frames from
    `/helper/<udid>/stream.mjpeg` over `net.connect`; input over its `/ws`
    socket as `[tag][JSON]` (0x03 touch, 0x04 button, 0x06 key, 0x0b scroll,
    0x0c software keyboard), HID volume, and `/config` for rotation.
  - **SDK and helper startup** use `device-tools.mjs` with Node. Launch platform binaries by absolute path with argument arrays, including `adb.exe` and `emulator.exe` on Windows. The launcher uses Node TCP connections to check helper readiness.
  - **iOS low latency** uses `ios-stream.mjs` to parse serve-sim’s local MJPEG stream and publish slots for the current view. The WebSocket input channel stays direct. On relay failure the mod reconnects to the original MJPEG endpoint.
  - **Android input** goes through the frame helper, not `adb`: the mod opens
    a second connection to the helper's port that starts with `INPUT\n` and
    writes one JSON line per event; the helper turns each into a gRPC call on
    the connection it already holds (~0.3 ms, against ~16 ms for a new
    `adb shell input` process):
    `{"t":"touch","x","y","p":1|0,"moving"}` → `sendTouch` (TouchEvent with one
    Touch, identifier 0, pressure 1 down/moving, 0 up);
    `{"t":"key","e":0|1,"k":usage}` → `sendKey` (codeType Usb, keyCode
    `0x070000 | usage`: bare usages are ignored); every key goes, modifiers
    included, so Shift, Ctrl and Alt combinations reach the device;
    `{"t":"scroll","x0","y0","x1","y1","w","h"}` → a one-finger drag that
    moves by each wheel step and lifts after 100 ms of quiet, so lists scroll
    and fling as under a finger. Commands run in order, and a move waiting
    behind another is replaced by the newer one. Points are in the **native
    portrait panel's** pixels: the emulator turns them for a rotated device,
    and Android handles apps drawn another way up. A frame point is turned
    back to the panel using the rotation carried by that screenshot
    (`Image.format.rotation.rotation`, sent as `X-Rotation`). Apply the
    rotation when the frame becomes visible. Older helpers without the
    header use `mProposedRotation` from `dumpsys window displays`.
    If the input connection fails, input falls back
    to `adb shell input motionevent` / `keyevent` / `swipe` in display
    coordinates (also mapped through `mCurrentRotation`, read after each touch).
  - **Display mode** (`display-mode.js`): Low latency starts by itself only
    when `updates().app.version` is in `TESTED_HERDR`; a saved
    `herdr-simulator.display` (`fast` or `compatible`) wins, and the older
    boolean `herdr-simulator.compatibility` still counts.
  - **Android frames** use `EmulatorController/streamScreenshot` on the port advertised by the emulator’s discovery file. The display helper listens on loopback at `27000 + console port`. Each view sends a desired short side at startup and when its size settles. Reconfigure capture for the largest active request. The helper stops capture immediately when the last viewer leaves, or when every viewer sent rate 0 (hidden). Each Herdr home that asks for `/ram/<home>` gets its own ring of slots in its own `mods/herdr-simulator-screen`, and only if that folder holds the screen mod's `mod.json`; other requests get image bytes. A second running instance of one AVD lists as its own device, id `avd:<name>@<serial>`.
  - **Raw capture** uses a private file on Linux tmpfs with the emulator’s MMAP transport. A bounded pool takes snapshots and wraps RGBA in a top-down BITMAPV4 header. As with any live single-buffer transport, a read can overlap an emulator write. Use Compatibility if tearing is visible. Unsupported transports, mixed direct/slot viewers, and other operating systems use PNG capture.
  - **Views**: the panel is `props.frames` (`"panel"`); a pane claims the
    lowest free `pane-N` from a `Set` on `globalThis` (shared by every copy,
    empty when Herdr starts) and frees it in `close()`. Choices live in shared
    `herdr-simulator.devices` keyed by view, plus `herdr-simulator.device` for the last pick.
  - **Frames on screen**: use in-memory frames when Herdr provides `setImage`.
    On Android, request `/ram/<encoded app home>`. The helper
    only offers shared frames to its own home. `ram-frames.mjs` gives every
    frame its own file name, `ram-<port>-<session>-<seq>.jpg`: a link on
    private tmpfs (or a hard link to a hidden backing file elsewhere). It
    creates each name 160 ms before use, so Herdr's watcher reports the new
    path before any view loads it, then writes the picture to the link's
    target outside Herdr's folder, which reports nothing. It publishes
    `X-Frame: <name> <width> <height>`, `X-Seq` and rotation over the
    multipart connection with a zero-length body. A path is never written
    twice, so Herdr can never hold an old picture for it.
    Herdr draws nothing for an image still loading, so the view stacks
    frames: every frame down to the newest one drawn 120 ms ago (loaded by
    then), at most eight. After each new frame it writes
    `SHOWN <seq> ...`: the frames it draws now. Delete a frame's file only
    once no view draws it and every view has drawn a newer frame. At most
    24 published frames wait; then the newest frame waits too, so a view
    that falls behind gets fewer frames, never a missing one. A view silent
    for 1 s while a frame waits is dropped; a hidden view (rate 0) keeps its
    frames. Without reports (an older view), keep the newest four frames.
    At startup remove links a crashed run left. The view still reads
    `X-Slot` from a helper before 1.1.1 and then keeps three layers.
    Compatibility mode and other platforms receive image bytes. Write at
    most once per 20 ms, cycling through nine files, and promote a frame
    after 100 ms. Only stack slots that have already been written.
- **`mods/herdr-simulator-screen`**: an empty mod (`main.js` renders a `div()`) whose
  folder holds the frames.
- Herdr functions: `exec`, `net.connect`, `writeFile`, `appHome`, `shared` /
  `setShared`, `props`, `nextCommand`, `theme`, `layout`, `window`, `run`
  (`layout.select`, `layout.show`, `layout.hide`).

## Watch out

- **Don't serve the frames with `node:http`.** Without a `Content-Length` it
  answers HTTP/1.1 with chunked encoding, and the chunk sizes land inside
  every frame the mod cuts out by `Content-Length`: each file starts with
  `\r\n`, no frame decodes, and the screen stays blank while the view says
  live.
- **Frames must live in another mod's folder.** Herdr refreshes an image under
  `mods/` when its file changes, but writing inside the mod's own folder
  reloads the mod.
- **A changed image shows ~100 ms later, blank in between.** Rewriting one
  file flickers; hence the ring of files and the delayed reveal. Measured on
  Linux with Herdr 0.1.16: at 50 ms the view jumps back to older frames, at
  100 ms and up it stays stable. A ring must outlast `RELOAD_MS` plus
  one frame on show: `(RING - 1) * FRAME_MS` > `RELOAD_MS`.
- **Don't use a new path per frame**: Herdr's image cache never evicts, so it
  grows by megabytes a second. `http://` paths don't load in `image()`.
- **Gate frames on a schedule**, not "20 ms since the last write": frames
  arrive unevenly, and the gap rule drops two where it should drop one.
- **Each compatibility view needs its own frame files**, or two views overwrite each other's
  frame on show. A mod pane can't learn its own pane id (its `props()` hold
  only what it was opened with, and `panes()` lists terminal panes only), and a
  fresh id per pane would leak decoded images, so panes reuse `pane-N` slots.
  Saving a mod file reloads every copy without `close()`, so a reload takes
  new slots and the old ones (and their device choices) stay taken until
  Herdr restarts. Read props with `props()` from `herdr`; `init`'s first
  argument is empty here.
- **Rotating Android through `user_rotation` doesn't work.** It turns the
  display inside a portrait framebuffer, so the frames show the app sideways.
  The gRPC `ImageFormat.rotation` field doesn't rotate the frames either.
  Turn the emulator (`emu rotate`) and keep `accelerometer_rotation` on.
- **A muted media stream reads 0 and ignores the keys.** `Muted: true` in
  `dumpsys audio` pins `STREAM_MUSIC` at 0; `cmd audio adj-unmute 3` clears
  it. The mod shows it as muted and doesn't change it.
- **Herdr's `PATH` can find a broken `node`**: start serve-sim and the helper
  through a login shell on Unix if Node cannot be launched. Use Herdr timers inside the mod.
- **`serve-sim --list -q` ignores its UDID**: match the running stream's
  `device` yourself.
- **Xcode 27**: without `SERVE_SIM_DISABLE_DEVICE_HUB_KEYBOARD=1` keys only
  arrive while Device Hub is frontmost; when
  `com.apple.coredevice.dtuhidd.active` is 1, taps do nothing until
  `serve-sim repair-input`.
- **Copies keep running while hidden.** Once shown, a copy stays alive while
  its block is in the layout, so the panel checks `layout()` (the `panel`
  column's `hidden`, `panel-body`'s `active`) and stops reading frames. The
  Android helper exits meanwhile, so reopening starts it again before reading.
- **Low latency rests on undocumented behavior**: Herdr re-reads a changed
  image after its file watcher batches the change (~80 ms), and the slot ring
  times its file names around that. A Herdr update can change it and make
  the picture freeze or flicker. Never reuse a file name for a new frame:
  a view busy with input reads several frames at once and loads a file
  after the watcher saw it change, and Herdr then keeps that old picture
  (frames jump back while tapping). Never show only the newest frames
  either: if all of them are still loading, the screen flashes blank. Run `scripts/bench/run.sh` on each new Herdr
  before adding it to `TESTED_HERDR`.
- **Two Herdr homes can share one emulator.** Both reuse the helper on its
  port; a helper that only served its own home gave the other one PNG bytes.
- **Emulator images must match the host's CPU** (`uname -m`); list the others,
  don't boot them.
- `herdr-app shot` runs on Herdr's main thread (~40 ms each): sampling faster
  than ~5 per second starves the view you're measuring.

## Done when

<!-- layout-only -->
- The `herdr-simulator` layout shows a Simulator button after Changes; clicking it opens
  the panel with the device streaming, and clicking again closes it.
<!-- /layout-only -->
- On Linux, with Herdr started without `ANDROID_HOME`, the picker lists the
  Android emulators and a running one streams.
- Every published Android slot contains a valid PNG or BMP. A still screen writes no new frames.
- Dragging a list scrolls it smoothly with no blank frames or jumps back.
- Rotate turns an Android emulator to landscape with landscape frames and
  phone-shaped corners, and back to portrait on the next press; its icon
  follows. A tap on a landscape app and on the sideways home screen both
  open what's under the pointer.
- On Android the helper holds two connections from Herdr per view (frames
  and `INPUT`); a tap opens what's under it, typing `hello` then Shift+`w`
  types `helloW` in a text field, and the wheel scrolls a list.
- Volume's icon matches the device's level (set it with `cmd media_session
  volume --stream 3 --set N` and it follows within 5 seconds).
- Stop shuts the device down and the view says so; picking it again boots it.
- Typing into a focused text field types on the device, Shift included.
- The picker lists iOS (on macOS) and Android devices under their headings;
  picking the other platform switches the stream within a few seconds, and an
  Android helper process exits a few seconds after the view leaves it.
- `herdr-app do pane.split --direction right --mod herdr-simulator` opens the same view
  in a layout without the panel, while the panel shows too, both live.
- Two panes can show an iPhone and an Android emulator at once, and picking in
  one leaves the other.
