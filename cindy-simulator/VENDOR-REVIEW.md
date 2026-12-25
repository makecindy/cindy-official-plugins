# Vendored runtime evidence

## Stream recovery after a device restart 0.3.39 (2026-11-06)

Local JavaScript patch only, on the existing verified Baguette v0.2.10 archive.
When `StreamSession` stops after its existing eight reconnect attempts, it sets
`data-viewer-unavailable` on its document. The Cindy controller already reloads
a frame carrying that marker when status reports the device Booted and ready
(the same path used for a 503 from the viewer proxy). A device that is shut down
and booted again while the view is open, or while the panel is not polling, now
returns to a live view instead of a dead "Stream disconnected" page. No host API,
endpoint, polling interval, timer, dependency, native binary or permission changes.

## Multi-contact projection parity 0.3.38 (2026-11-06)

Local JavaScript patches only, on the existing verified Baguette v0.2.10 archive.
`Screen`/`PointerInterpreter` pass forward and inverse mapping to every gesture
source; the same projected contacts feed the HUD. `ScreenPieces.project` is the
bilinear inverse counterpart used by both folded halves. 3D Interact creates a
clipped lit-screen input surface with the existing `data-cindy-trackpad=contacts`
host contract; Pose retains camera controls. Geometry updates resize that surface
without rebinding active input, and fold/panel/orientation changes cancel contacts.
No host API, privileged bridge, dependency version, native binary, endpoint,
download, dynamic-code mechanism, credential handling or permission changed.
The existing host opt-in is already declared on the controller HTML. Reproduction
is recorded in `vendor-web.patch`; hashes are in `vendor-inventory.json`.
Runtime/acceptance evidence and limits: `../docs/simulator-gesture-parity.md`.
Review follow-up: `vendor-web.patch` is regenerated as one diff per file against the pinned archive and replays cleanly with `patch -p1` (every resulting file byte-identical to `vendor/`). 3D wheel pan now measures travel on the mapper's unclamped coordinates, so a pointer parked at a screen edge still reverses immediately.

## Interactive animation wait 0.3.9 (2026-10-29)

New control sessions set the existing WDA animationCoolOffTimeout setting to zero before reporting ready. The default post-gesture quiescence wait blocks the main route queue also serving screenshots. Cindy's display-targeted viewport points now go directly into the existing synthesized touch path, avoiding an accessibility snapshot for each XCUICoordinate.screenPoint resolution. Other origins retain upstream resolution. This retains input completion/error handling, fresh display/bounds checks, gesture duration and explicit observation waits for Agent tools. The native source patch changes; the pinned archive is unchanged. No new endpoint, polling, cache or permission.

## Third-party keyboard readiness 0.3.8 (2026-10-29)

The existing read-only `/cindy/keyboard-ready` route now checks visible Key descendants rather than requiring a Keyboard container and a hittable key. Live Air evidence exposes third-party keyboard keys without that container; the former check prevented text from being sent. The two-second bound and no-send-on-timeout behavior remain. Only `native/wda-network.patch` changes; the pinned upstream archive and licenses remain unchanged. No new route, listener or permission.

## Visible control status 0.3.7 (2026-10-29)

The physical body establishes its own stacking context so its screen/mask cannot cover control notices or team buttons. During the existing bounded startup loop, the last 16 KiB of the owned runner log is checked for Xcode's locked-device diagnostic; the viewer reports waiting for unlock and a specific timeout reason. No extra background polling, input replay, credential access, vendor bytes or native build changes.

## Stable viewer zoom 0.3.6 (2026-10-29)

Physical percentage zoom now sizes the original body directly, including the viewer's fixed padding. Body/artwork changes notify the parent to remeasure. Shared handheld measurement uses the frame actually laid out instead of feeding a previously inferred zoom factor back into itself. No vendor bytes, dependencies, endpoints or permissions changed. Regression evidence covers repeated percentage measurements, resize, reopen and fit; see `.tests/baguette/physical-verification.md`.

## Physical screen availability 0.3.5 (2026-10-29)

Live CoreDevice evidence from iPhone Air omits both active and uniqueId even with backlightState=activeOn. A sole integrated display may omit active; explicit false and ambiguous multi-panel records still reject. Without uniqueId, capture uses devicectl’s documented default only for the selected primary display. Before/after geometry checks remain. The existing preview loop continues after temporary failures with a one-second interval, without a second blocking status request. No input replay, signing, new listener, endpoint or dependency. Screen-off/connection hints replace raw capture diagnostics and stale frames cannot accept user input.

## Physical device shell 0.3.4 (2026-10-29)

Reuses the unchanged Baguette v0.2.10 `chrome layout/composite --device-name --panel` CLI and `_Bezel` DOM component. Matches CoreDevice hardware models against the local `simctl list devicetypes` catalog; panel selection uses integrated-display sizes from Xcode capabilities. Fixed local `plutil`/`sips` commands read and rasterize DeviceKit masks; temporary raster files are removed. Assets remain on the user’s Mac and are not redistributed. Capability-protected definition responses contain in-memory artwork; no new listener, remote endpoint, credential, native patch, signing requirement or vendor bytes. Frame polling and input routing remain separate from artwork lookup. Rotated body/cutout/mask geometry is shared and live canvas listeners survive panel changes.

## Physical preview scheduling and keyboard readiness 0.3.3 (2026-10-28)

Preview reuses paired-device/display metadata for at most two seconds and refreshes it without blocking fresh frame delivery. Reads from multiple open views share the current in-flight capture; no old-frame queue, persistent cache, new listener or timer is added. Inputs and exports retain fresh discovery/geometry. The existing paired WDA listener adds a read-only `/cindy/keyboard-ready` endpoint using upstream FBKeyboard readiness polling bounded to two seconds. The caller sends text only after ready=true; timeout is not_executed. Adjacent unsent text batches preserve operation boundaries and never retry sent input. WDA application errors no longer falsely mark the transport disconnected. Source archive, credentials, dependencies and permissions are unchanged.


## Physical preview and touch dispatch 0.3.2 (2026-10-28)

Adds a read-only `/session/:sessionId/cindy/frame/:displayID` route to the existing paired-tunnel WDA listener. Display IDs are bounded to 1–1024; first-party callers derive them from CoreDevice. Screenshots time out at five seconds, encode JPEG on the phone and scale to a maximum 1280-pixel long edge. No second listener, LAN binding, download, credential or new Host permission. The complete source change remains in `native/wda-network.patch`; the pinned upstream archive and licenses are unchanged. The loopback viewer preserves its origin/capability checks, and input still validates current display geometry. Native screenshot exports and unsigned viewing retain CoreDevice capture. The shared core dispatcher now admits the viewer’s physical_touch operation, with regression coverage through core (the previous isolated viewer test omitted that layer).


## Physical control 0.3.1 (2026-10-28)

Viewing uses fixed CoreDevice display/capture commands, independent of signing or runner state, and deletes temporary frame files after each capture. The viewer now serves the existing simulator controller and shared touch overlay. First user input prepares control; it never replays that input after setup. Signing discovery uses `security find-identity -v -p codesigning` and public `security find-certificate -a -p` metadata, matches valid development identities by certificate fingerprint, and reads the certificate OU (not the CN suffix) as team ID. No private keys or account credentials are exported. A unique team or the installed runner's team is selected automatically; ambiguity requires a named choice. Choices remain in memory and the installed runner provides the next-session preference. No new vendor bytes, dependency, third-party endpoint or host permission is introduced by this follow-up.

Added Appium WebDriverAgent v15.1.6, revision `5f8280e761dc0b5b9b28368e63a8f0cc8d868346`, BSD-3-Clause. Official source: https://codeload.github.com/appium/WebDriverAgent/tar.gz/refs/tags/v15.1.6 . `vendor/wda/source.tar.gz` is the original archive, SHA-256 `98c8f7102768aa10530c9b124be39d66a06a146631708416348b88f2db1a56c3`, checked before every extraction. The original licenses and source remain inside; combined notices include CocoaHTTPServer, RoutingHTTPServer and CocoaAsyncSocket.

`native/wda-network.patch` is the complete local source diff: disable the unused MJPEG listener, preserve a bare IPv6 interface address in CocoaAsyncSocket, and add an explicitly selected display ID to screenshots and XCTest touch/text event records. A bounded custom setting accepts only numeric display IDs 1–1024; the host selects a currently active integrated display from CoreDevice, never a caller-selected screen. Text synthesis uses a generic event name and requests redaction. Older XCTest runtimes reject secondary-display input instead of silently sending it to the primary panel. The runner's HTTP listener binds only to the paired device's current CoreDevice IPv6 tunnel address. No caller-selected host, remote download or arbitrary shell command is accepted. Physical discovery uses exact CoreDevice identifiers, with hardware UDIDs retained internally. There is no new third-party account storage: explicit Connect delegates signing/provisioning to the installed Xcode and the user's selected development team. Xcode may contact Apple's provisioning services through its existing account; credentials are not read, copied or logged by the plugin.

The worker runs fixed `xcrun devicectl`, `xcodebuild`, archive extraction/patching, codesign verification, and device-scoped log commands. Xcode build/test processes are owned, bounded and cancelled on disconnect. Builds omit host compiler include variables, disable explicit Clang modules, and keep compiler warnings nonfatal for upstream optional/generated include paths on Xcode 27; actual compiler errors still fail. A source/patch digest preserves extraction timestamps between reconnects; Xcode still checks and signs on every connection. The user-facing viewer binds loopback, requires exact host/origin and a per-process capability, validates opened devices, bounds requests and never accepts arbitrary WDA routes. Physical input errors retain executed/unknown outcomes and are never automatically retried. Read-only screen polling is independent of input locks. Screenshot/log artifacts and runner build files stay in the plugin's local data directory; tests use isolated temporary data.

Baguette and Android vendor assets remain unchanged. Test and runtime evidence: `VERIFICATION-physical.md`.

## Input and presentation lifecycle 0.2.32 (2026-10-27)

The design references NeoSimulator's keyboard ownership and presentation separation; no NeoSimulator source or dependency is bundled. Existing Baguette/runtime versions, network destinations, permissions and Xcode preferences are unchanged. The local keyboard Web patch now drops unsent requests on window blur/pagehide and removes its named mouse/focus listeners on detach; queued requests are not replayed after late completion. `vendor-web.patch` is regenerated against its existing verified upstream baseline and the keyboard inventory hash is updated.

First-party controller changes add a device-specific browser keyboard preference and toggle advanced tools in place, preserving the same iframe/stream/recorder. Native `keyboard --check <developerDir>` loads and checks only the framework classes/selectors/symbol used by this helper, without creating a device session or sending HID. The input path uses the same check, and environment diagnostics report failure separately from the runtime catalog. The helper is rebuilt and ad-hoc signed from `native/keyboard.m` using the keyboard command in `native/build.sh`. Actual input remains device-scoped; delayed hardware-keyboard cleanup reuses the existing timer and private-device simctl command. Detailed test results and remaining host-window acceptance are in `VERIFICATION-input-lifecycle.md`.

Upstream: [tddworks/baguette v0.2.10](https://github.com/tddworks/baguette/releases/tag/v0.2.10), macOS arm64 release (Apache-2.0, © tddworks). Original release archive SHA-256: `2650f1e6c371c7b7512d5303666efad5804dec01a96e04a729a1fa39a2a65d88`, matching the GitHub asset digest (checked 2026-10-21). The two native executables are rebuilt from the official source (the version constant plus one rendering fix, see below) to keep the whole-program LTO size; `vendor-inventory.json` enumerates all 103 packaged upstream files with SHA-256 and byte size, and `node native/inventory.mjs` (also a plugin test) fails when a tracked vendor file drifts from it. The release Web folder is byte-identical to the tagged source. Since 0.1.24 the plugin icon is Cindy's own iOS Simulator icon; the Baguette logo is no longer shipped.

## Exact source modifications

Plugin 0.2.60 restores Chromium single-touch edge metadata using the same EdgeBands thresholds and orientation helper as the legacy touch path. Stream options survive move/up/cancel and are cleared on release and single/pair transitions. A surviving finger after a pair is not reclassified as a newly-down edge gesture. No native binary, permission, endpoint or new transport mechanism changed; see the repository's gesture verification record for source and runtime evidence.

Plugin 0.2.59 bounds the iPhone wheel-move pair once before both dispatch and overlay projection. The native backend already clips these positions; this fixes only the mismatch in edge indicators. Raw wheel scale, pan limits, native contacts, native binary, permissions and endpoints are unchanged. The regression compares pan/pinch dispatch and overlay at all four edges and three view scales, including reversal and idle clearing. Runtime evidence and limits are in `docs/simulator-gesture-verification.md` in the repository.

Plugin 0.2.28 marks the flat screen for host-native trackpad input and handles Chromium's real TouchEvents in `touch-gesture-source.js` (independent stable contact ordering, immediate movement, explicit release/cancel and detach cleanup). Safari keeps its existing gesture-event source. No new plugin bridge, permission, network target or native executable; Baguette remains v0.2.10. The host owns AppKit capture and delivers standard browser input. Unit tests exercise the production touch source; host runtime tests cover cross-origin/nested frame input. Physical hardware feel remains a separate acceptance check.

Plugin 0.2.24 additionally patches `baguette/gestures/wheel-gesture-source.js`: pan and pinch indicators project each dispatched contact into view coordinates. This fixes the mirrored second pan indicator and keeps pinch indicators aligned when the pointer moves. Touch dispatch and styling are unchanged; no new network, execution or credential behavior. The regression harness covers both axes, reversal, scaled/offset views, moving pointers, pinch and idle clearing. Full Cindy/device visual verification remains pending.

`vendor-web.patch` is the complete diff, with context, against the v0.2.10 release archive's `Web/` (byte-identical to `Sources/Baguette/Resources/Web` at the tag), regenerated with no offsets after the rotation change below (v0.2.8 added the `sim-notify.js` card, shipped unmodified; v0.2.10 gives the 3D stage its own `Baguette._Keyboard`, which therefore also uses the patched `/clipboard` path). These ten Web files differ (nine carried-forward patches, the reviewed Duo edge-drag fix, and the 0.2.7 Defaults toggle removal):

- `stream-session.js`: bounded reconnect after unexpected socket close; cancel scheduled reconnect on deliberate stop.
- `baguette/parts/keyboard.js`: delegate key/text/clipboard actions to the same-origin /clipboard private-device bridge (fragment port never selects a destination), suppress OS repeats and duplicate in-flight paste, serialize keys/paste/copy, report queue overflow with English fallback for added input errors, drop unsent keys on blur/hide/detach/release.
- `baguette/parts/bezel.js`, `baguette/carplay/carplay-frame.js`, `sim-native.html`: standard arrow cursor instead of crosshair.

- `farm/farm.html`: remove remote font/preconnect links; keep the existing system-font fallback and all Device Farm controls.
- `sim-location.js`: map tiles/search use same-origin `/map/` routes; the Node worker validates coordinates/query length and sends HTTPS only to fixed OSM hosts, with no redirects or forwarded credentials.
- `sim-native.js`: toolbar labels use textContent, preserving literal text instead of interpreting DOM-sourced titles as HTML.
- `sim-3d.js`: fallback selector escaping uses CSS hexadecimal escapes for every code point, including backslashes and quotes.

The first-party `native/keyboard.m` adapts Baguette’s SimulatorKit ABI and device resolution (Apache-2.0); its source and `native/build.sh` accompany the ad-hoc signed Apple Silicon binary. It waits for every delivery completion, releases keys on partial failure, refuses a foreign/default device set and serializes helper access using a per-device lock. It does not restart SpringBoard or extract clipboard/account contents.

- `sim-native.js` (rotation): upstream rotates the bezel with a CSS transform inside the portrait-sized layout box, so a landscape device is clipped; the patch swaps the frame's width/height while landscape and re-centres it (`fitRotatedFrame`, rerun on resize), adds `__nativeRotateBy(step)` for left/right rotation and `__nativeOrientation`. Loading/boot completion no longer writes portrait or a remembered browser value to the guest. Flat views restore a per-device localStorage viewer pose before their first paint, without animation. A known pose survives reconnects: an app/AX orientation (for example portrait-only Home on a sideways phone) must not override the bezel. Only views without a known pose seed it through the existing `describe_ui` WebSocket message (one-point hit test). Unavailable storage still preserves the pose in page memory; invalid storage is treated as unknown. Retired-stream responses and responses overtaken by manual rotation, including a complete turn back to the starting pose, are ignored. Flat viewer screenshot exports capture one native framebuffer and rotate it to the displayed pose; dimensions come from the captured PNG, with no AX/input geometry probes or lower-resolution video-frame copy. Agent captures and viewer exports without an explicit flat pose retain live geometry/panel checks. Foldable panels retain the existing live hinge/lit-panel path. Template, device metadata and hinge reads run concurrently to shorten page reconstruction. Only explicit rotation uses the existing `/orientation` route; no new endpoint, network destination, download, execution or credential handling is introduced.
- `sim-native.html`, `sim-native.js` (0.2.7): remove the Defaults card toolbar button and its overflow-menu row. The card scripts stay unchanged but cannot be opened; `node/viewer-proxy.cjs` returns 404 for its routes (see the 0.2.7 review).

## Outbound-domain and execution scan

Source URL scan of all vendor JS/HTML/CSS/JSON identified:

- `nominatim.openstreetmap.org`, `tile.openstreetmap.org`: pre-existing optional location search and map tiles (`sim-location.js`). User-triggered functionality now routed through the autonomous Node worker fixed endpoints; browser requests stay same-origin.
- `fonts.googleapis.com`, `fonts.gstatic.com`: removed from `farm/farm.html`; existing CSS system-font fallbacks are used without font downloads.
- `leafletjs.com`: library attribution; `bugs.chromium.org`, `bugzilla.mozilla.org`: CSS comment references; `www.w3.org`: SVG namespace constant. These are not added runtime API clients.
- `127.0.0.1`: the added clipboard bridge; exact Origin and random capability required (persisted with the port in a 0600 file under the BaguetteCindy data directory so open tabs reconnect after a Worker restart; retired when simulators are turned off), request body capped at 40 KB, no clipboard content logging.

No eval/new Function calls or added executable base64 blobs were found in the ten modified upstream files or first-party Node/native code. Leaflet contains its upstream embedded transparent GIF and CSS assets; no executable payload was added. The full Baguette binary includes more upstream capabilities than the 16 exposed Agent tools: this PR does not claim to audit every native feature by reading JavaScript. Native binary and new plugin admission require maintainer review; the runtime’s own private-framework ABI is not a stable Apple API.

The plugin declares Node and loopback preview, uses fixed executable paths and argument arrays (never shell interpolation), no managed credentials, and launches Baguette with `--no-plugins`. Simulator apps retain their own network/auth state; App input may still trigger external actions. No command download occurs at runtime. Dependency licenses from the upstream tag’s Package.resolved (including build/test-only packages) and Leaflet 1.9.4 are reproduced in THIRD-PARTY-LICENSES.txt.

## Known limits and verification boundary

Native WebSocket disconnect SIGABRT was observed with 0.1.98. On 0.2.7 with Xcode 27.1 / iOS 27.1 it did not reproduce: about 25 minutes of three concurrent loops opening and dropping flat and 3D streams (clean close and TCP reset, 0–800 ms holds) left the same server process running (2026-10-21). Bounded recovery is preserved. Worker shutdown also stops the controller. Browser session ownership is separate from persistent simulator data. Historical tests cover the bridge and real iOS 27 native input. The installed 0.2.0 candidate checks and the 0.2.7 local smoke are recorded below and in VERIFICATION.json.

The proxy bootstraps an HttpOnly SameSite=Strict capability cookie only from a token-authenticated control request. All proxied viewer HTTP, map and WebSocket routes require it; credentials are stripped before HTTP forwarding. The empty controller shell is public so its fragment can authenticate. This protects the proxy, not against same-user processes that can access CoreSimulator or the upstream Baguette loopback listener directly. Manual restart excludes only the retired child from crash accounting.

Minimum OS evidence: `xcrun vtool -show-build` reports `LC_BUILD_VERSION minos 15.0` for both bundled Baguette and native/keyboard. The worker checks `/usr/bin/sw_vers -productVersion` before launching either binary and rejects older or unrecognized versions with UNSUPPORTED_OS.

Viewer transport boundary: these scripts run in the external page opened by `cindy.preview`, not the plugin sandbox/Panel. Keyboard requests use relative `/clipboard` on that already-open preview origin; no hostname or port is chosen from input. `main.js` uses `cindy.node.request` to start the declared Node runtime and `cindy.preview` to open its declared preview host. The page has no `cindy.fetch` API. External OSM requests remain in fixed-endpoint Node code.

Native helper update: releaseKeys submits HID usages 4–231 before waiting once on a dispatch group, with a shared one-second acknowledgment deadline. Missing callbacks no longer prevent subsequent key-up submission. A serial callback queue aggregates delivery failures; timeout returns failure without reading mutable callback state, and late callbacks retain their resources. Rebuilt with `sh native/build.sh` and verified ad-hoc signature. Updated native/keyboard SHA-256: `96a8eeb56f41ab6bab253e96a2e85398f9d7009f8a50cf250dbfc48dc4c623fd`. The macOS Objective-C regression compiles the production functions and uses actual dispatch queues, covering first/middle/last/all errors, no callbacks and delayed callbacks; it confirms all 228 submissions and a timeout under three seconds. This native regression is explicitly skipped on non-macOS runners. The keyboard helper binary is unchanged by the 0.2.0 upgrade; its Duo Unicode input was verified in the installed Cindy Beta package.

## 0.2.0 upgrade review (2026-09-26)

- Official release: https://github.com/tddworks/baguette/releases/tag/v0.2.0 . Nine existing Web patches were reapplied. Baguette and HingeControl were rebuilt from the official tag with `vendor-native.patch`, covering the private-set compatibility problems reproduced below.
- `Package.resolved` is byte-identical between v0.1.98 and v0.2.0. Dependency licenses and the existing logo attribution are retained. Baguette's host executable still declares macOS 15.0 as its minimum.
- New execution: upstream `GuestHingeMotor` installs the bundled HingeControl executable into its content-addressed local cache and spawns it inside the selected simulator via `xcrun simctl spawn`. It registers virtual HID services and dispatches hinge and hardware-button events. This is shipped code, not a network download. It persists while the serving process owns it. The viewer now exposes real device pose changes; descriptions in all four locales disclose their effect on the foreground app.
- New asset resolution reads `V68.usdz` from the selected Xcode DeviceKit resource path. The shipped Duo model definition has null downloadURL/file/sha256; no new remote model endpoint. Reviewed the new `xcodeResource` branch of VerifiedDeviceAssets and the Duo definition. Existing non-Duo model/download behavior is unchanged.
- New Web behavior: hinge/3D/panel messages and pose updates use the authenticated existing loopback proxy. No new external domains or credentials are introduced. Existing no-plugins launch, OSM proxy, remote-font removal, keyboard queue, capability cookie and reconnect controls remain.
- The first-party clipboard path now mirrors the upstream CoreDevice-first write with a private-set simctl fallback, preserving stdin transport and keyboard delivery acknowledgements. Regression cases cover successful Unicode writes, old-Xcode fallback, write failure without stale paste, and rejection of foreign devices.
- Native compatibility fixes: `DeviceHost.deviceSetPath` carries the selected set into `SimctlIOCapture` and `GuestHingeMotor`; Foundation Process argv remains an array. `DevicectlHinge` uses the bundled HingeControl monitor for custom sets because CoreDevice cannot discover those devices. Its monitor dynamically loads the system CoreMotion framework and reads CMAngleManager sensor updates; angles come from the guest, never the requested command. The child timeout is bounded to 1–86400 seconds, and cancellation terminates its process. No new network, credential or dynamic-download path is added.
- Model matching accepts CoreSimulator's stable display type name as well as the identifier and user name. A renamed Duo previously returned no model. It now resolves the same Xcode-local model.
- simctl clipboard fallback explicitly uses UTF-8 locale. The installed worker otherwise inherited an ASCII locale and rejected Chinese stdin; the fixed path was checked against guest pasteboard and visible Settings search.
- Official source archive SHA-256: `5414809d0217a128a99508f7d9a36e8ab5da524125c3180e86bdc509cf948559` (`https://api.github.com/repos/tddworks/baguette/tarball/v0.2.0`). `native/build-baguette.sh` verifies this archive, applies the shipped patch, builds with pinned Package.resolved, and copies only the two rebuilt executables. Full inventory records the packaged bytes. The native patch includes motor routing and renamed-model regressions.
- Installed-client checks: Cindy 0.1.93 Beta, Xcode 27.1 beta (27A9269), iOS 27.1 (24A94401), private Duo. Actual sidebar pixels confirmed 0° and 130° pose rendering. Touch navigated Settings; Unicode input rendered Duo测试 once. Xcode 26 integration and exhaustive viewer features are not claimed.

## 0.2.7 upgrade review (2026-10-19)

- Official release: https://github.com/tddworks/baguette/releases/tag/v0.2.7 . Official source archive SHA-256: `c7a3003515af13c752af5cdbb8846cbf6dc0b819c3645f6b98e17951a4927771` (`https://api.github.com/repos/tddworks/baguette/tarball/v0.2.7`); `native/build-baguette.sh` verifies it. `Package.resolved` is byte-identical to v0.2.0, so dependency licenses are unchanged.
- No URL or host literal was added or removed in Swift, Objective-C, Web, JSON or shell sources; no new download, eval/new Function or credential handling.
- Native patch rebased. Upstream now passes the selected device set to `GuestHingeMotor`, `SimctlCapture`, `HostExternalDisplays`, `GuestFrontmost` and `SimctlCameraGuest`, and matches renamed devices by stable device type, so those hunks were dropped. Remaining changes: the read-only HingeControl `monitor` (CoreMotion `CMAngleManager`, before any HID service), `DevicectlHinge` reading it through `simctl --set … spawn` for custom sets (CoreDevice cannot discover them), the new observed-screen sample in `SimulatorKitDisplay` using the same set, and the 0.2.7 version stamp. A DevicectlHinge regression covers the argv. The full upstream suite (2449 tests) passes with the patch. Upstream main #117 (after v0.2.7) implements the same guest read; drop this patch once a release contains it.
- DefaultsLookups (new): a dylib that swizzles NSUserDefaults getters and writes looked-up keys and registered defaults to `/tmp/BaguetteLookups-<UDID>-<bundle>.plist`; injected only by Baguette's own `simctl launch` (Defaults card relaunch). The new `/simulators/:udid/{defaults,defaults.json,defaults-groups.json,apps.json,relaunch}` routes read or rewrite any app's UserDefaults (which may contain tokens) and ignore the private device set. The plugin does not bundle the dylib, removes the toolbar entry, and its proxy returns 404 for those routes after percent-decoding and slash collapsing; the CLI `defaults --file` import is never invoked.
- HingeControl adds `frontmost` (read-only AX, adapted from facebook/idb under MIT; `LICENSE.idb` ships beside the binary and in THIRD-PARTY-LICENSES.txt), `--deadline` and `done <status>` replies. On timeout the host kills the helper by its reported guest pid (upstream behavior).
- Web: new Handheld mode (`localStorage` for button position only) and Defaults card files escape app-controlled strings with `esc()` in double-quoted attributes or text; no new external resources, `window.open` or `postMessage`.
- VirtualCamera, VirtualMotion and VirtualNetwork sources are unchanged; the existing tracked dylibs (the tagged source's committed builds) are kept byte-for-byte. Models, plugins and the nine USDZ files are byte-identical to the v0.2.7 release; `binary-dependencies.json` now pins that archive.
- Local smoke (2026-10-19, Xcode 27.1 27A9269, private-set iPhone Duo on iOS 27.1): `--version` 0.2.7, `hinge` read 0° through the guest monitor, `describe-ui`, `screenshot` and `serve` (`/simulators`, device page, `/hinge`) succeeded with the LTO build. Installed-package verification in Cindy Beta remains a separate PR gate.

## Controller redesign and patch-port correction (2026-10-19)

- The 0.2.0→0.2.7 web port first reused the zero-context `vendor-web.patch` by line number; two hunks landed in the wrong functions (`syncLitPanel` above `handheldMode`, and `onLitPanelChange: syncLitPanel` inside `toggleLocation`, a syntax error that made `/simulators/:udid` fall back to the device list). Found by loading the page in headless Chrome, not by the static scans. The port was redone from a context diff of the 0.2.0 vendored tree against the 0.2.0 source, applied to 0.2.7 with no rejects; `.tests/baguette/vendor-syntax.test.cjs` now parses every vendored and first-party script and asserts the 3D attach callback sits inside `toggle3D`. Both patch files carry context from now on.
- The controller (`node/control.html`, `control.css`, `control.js`, `control-model.js`) replaces the previous header + `devices.js`. Cindy draws all chrome; the Baguette page is loaded as `/simulators/:udid?handheld=0` (device with its bezel; since the Device Hub-style redesign, previously `handheld=1`, screen only) and receives one injected `<style>` (same origin through the proxy) that hides `.top-bar`, `#nativeRightRails`, the preview banner, the handheld button/hint and the floating theme / sidebar-view toggles, makes the stage transparent and applies a device-family corner radius. Toolbar buttons call the page's existing `window.__native*` entry points (Home, rotate, shake, app switcher); screenshots go through the plugin's own `screenshot` method; "Baguette advanced tools" reloads with `cindyFull=1` and un-hides the workbench. The 3D canvas gets the stage's definite height (upstream's `height:100%` on a grid item resolves to auto, so a stage wider than the stream cut the device off at the bottom; `object-fit:contain` and `ScreenQuad.contentRect` keep input mapping). The foldable 3D stage's own posture picker is hidden; the controller's Closed / Half Open / Flat buttons call the same `set_pose` message through `window.__cindyPose` (`node/viewer-stage.js`). Zoom is a CSS size on the Cindy frame (fit, or a percentage of the device's `definition.json` viewport in points). No Baguette route or capability is added; the management view's Erase / Delete use `simctl --set <private set> erase|delete` after shutting the device down through Baguette.
- `/control-api` gains `boot` (→ `settings_boot`) and `screenshot` (→ `screenshot`); both run under the runtime lock and the user's run switch. Defaults routes remain blocked.
- `control-model.js` holds the pure view logic (presence, overlay priority, idle countdown, device rows without UDIDs, newest-iPhone default) and is unit-tested; `control-page.test.cjs` drives `control.js` against a minimal fake DOM for load-once, recovery, start-after-shutdown, idle card and device switching.
- Settings page follows Cindy's settings-row layout, adds a one-tap first-device creation (`catalog` / `create` over the settings channel → `viewer_catalog` / `create_device`), and shortens copy.

## Task page and management view (2026-10-21)

- `task.html` / `task.js` / `task.css` (manifest `taskView`) are the per-task simulator: a page in each task's right sidebar that embeds this plugin's own loopback controller in an `<iframe>`, so the live screen shows without browser chrome. The page reads its task from the `session` query parameter; each task is bound to one device (worker `task-bindings.json`). With no device bound it lists devices (use one, or create a new one); a bound device that is off shows a start card.
- `manage.html` / `manage.js` / `manage.css` (manifest `mainView`) are the cross-task management view: every private device with its state and the number of tasks using it, plus start, shut down, rename, create, and open-in-current-task.
- `main.js` binds the calling task to the device on `boot` / `open_viewer` / `launch_app`, opens the task page with `cindy.taskView({sessionId})`, and pushes the controller URL over `BroadcastChannel('baguette-pages')`. Hosts without `cindy.taskView` fall back to the sidebar browser (`cindy.preview`) unchanged.
- Host side (makecindy/cindy, `ghostPanelLoopbackEmbedAllowed`): a plugin that declares a page (`panel`, `mainView` or `taskView`), `node` and a loopback `preview.hosts` entry gets `frame-src 'self' http://127.0.0.1:* http://localhost:*`; the partition gate admits the page's loopback sub-frame, a nested sub-frame on the same host:port, and that frame's same host:port requests (scripts, XHR, WebSocket). The plugin pages themselves still cannot reach the network. The controller and the proxied device page answer `frame-ancestors 'self' cindy-ghost://cindy-simulator`, so only this plugin's own pages can frame them.

## 0.2.8 upgrade and maintenance pass (2026-10-21)

- Official release: https://github.com/tddworks/baguette/releases/tag/v0.2.8 . Official source archive SHA-256: `f0fe577bf6319105773b1e7419bdc3a6e9d507efc8bcc69cc38c31cb605330c8` (`https://api.github.com/repos/tddworks/baguette/tarball/v0.2.8`); its tree is identical to `git archive v0.2.8`, and `native/build-baguette.sh` verifies it. Release Web resources are byte-identical to the tagged source; the nine USDZ models and the VirtualCamera / VirtualMotion / VirtualNetwork builds committed in the tagged source are unchanged from v0.2.7 (the release archive's dylibs differ only by CI rebuild, so the source-committed builds are kept).
- 0.2.8 brings the guest hinge read upstream (#117: `GuestHinge` reads CoreMotion inside the guest with `--set`), so the plugin's HingeControl `monitor` / `DevicectlHinge` patch is retired. It also adds remote notifications (`POST /simulators/:udid/notify`, `sim-notify.js`): the panel escapes values into attributes and reports results with `textContent`; delivery is `simctl push`. No new host literal, download, eval or credential handling.
- `vendor-native.patch` now carries two upstream fixes plus the version stamp. (1) Every `simctl` call that names a device passes `--set` for a custom device set (upstream PR https://github.com/tddworks/baguette/pull/122). Without it, the upstream shake, status bar, location, appearance, logs, photos, open-url, app install/launch, notify and injection paths fail with `Invalid device` for this plugin's private set (reproduced: `POST …/shake` and `GET …/status-bar` returned 500). (2) Live 3D streams free their scene on close (upstream PR https://github.com/tddworks/baguette/pull/123): a foldable's `onPose` closure captured the box that held it, keeping the RealityKit scene, both screens and the socket alive (~30 MB per closed stream), and every stream re-ran `Entity.load` (~0.6 MB each). The full upstream suite (2536 tests in 305 suites) passes with both.
- Viewer proxy now also 404s routes the viewer never needs: `/simulators/:udid/input` (plugin-API gestures over HTTP), `/simulators/:udid/carplay-display` (clicks Simulator.app menus via AppleScript), `/plugins/…` (runs plugin commands), `/bakeries…` (clones git repositories), `/farm…` and `/devices/…` (physical-device twin). `/plugins.json` and `/devices.json` stay readable for the page (`--no-plugins` keeps the former empty).
- Resource use, measured on Xcode 27.1 against an idle iPhone Duo: an idle flat MJPEG stream sends no frames; an idle flat H.264 stream re-encodes at ~45 fps (+~5% CPU); a 3D stream costs ~+10% CPU; and a hidden sidebar tab kept all of it running. `viewer-stage.js` now sends `set_fps 2` to the page's stream sockets while the page is hidden and the default 60 when visible.
- Unpatched 0.2.7/0.2.8 left about 33 MB resident per closed 3D stream (15 connections → 650 MB, 30 → 1 GB; flat streams plateau near 66 MB); foldables use the 3D stage and reconnect on every task-page load, and a long session reached 12 GB. With fix (2), 30 connections leave 233 MB. As a backstop the worker also restarts an idle server (no viewer connected for 60 s) above 1.5 GB on the same port.
- The host force-kills a stopping worker after 2 s, shorter than shutting devices down; a `serve` child then outlived its worker under launchd. Exit paths now SIGKILL `serve` before shutting devices down, and a starting worker reaps orphaned `serve` processes of its own binary and device set.
- Clipboard writes for `type_text` go straight to `simctl --set … pbcopy` with the exact UTF-8 read-back: `devicectl device pasteboard copy` reports "device was not found" for private-set devices.

## 0.2.10 upgrade (2026-10-21)

- Both fixes from the 0.2.8 pass were merged upstream (tddworks/baguette#122, #123) and released in v0.2.9; v0.2.10 adds iPhone Duo input fixes (touches stay on the digitizer they went down on, the 3D page follows the lit panel across a fold, keys go through the guest keys service, the 3D stage forwards the keyboard). `vendor-native.patch` is now the version stamp plus one rendering fix: the live 3D stage's background colour is built with `CGColor(srgbRed:…)` instead of `CGColor(red:…)` (Generic RGB, gamma 1.8), so the page colour Cindy passes renders as the same colour instead of a lighter box around the device (#1f1f1e came out as #292929; measured from a screenshot). One line in `RealityKitDeviceScene.swift`; offered upstream on branch `fix/3d-background-srgb`.
- Release archive `2650f1e6…` matches the GitHub digest; source archive `b41596dc…` (`https://api.github.com/repos/tddworks/baguette/tarball/v0.2.10`) equals `git archive v0.2.10`; release Web equals the tagged source; USDZ models and the VirtualCamera / VirtualMotion / VirtualNetwork builds are unchanged. `vendor-web.patch` applies with no offsets.
- Real-simulator smoke 17/17 (iPhone 18 Pro iOS 27.0, iPhone Duo iOS 27.1); 30 open/close 3D cycles leave `serve` at 293 MB.

## Agent tool set rework (0.1.25, 2026-10-22)

No vendored file changes; first-party Node only. Driven by a review of past Cindy tasks (models injected events into game processes, downloaded AXe/idb, drove Device Hub windows with computer-use, slept and re-screenshotted, and tested stale builds).

- Tools are regrouped by intent within the host's 16-tool limit: `device` and `app` and `viewer` take an `action`; `runtime.cjs` routes each to the existing worker operations (`boot`, `open_viewer`, `launch_app` still bind the task). New operations: `gesture`, `wait_for`, `capture`, `set_state`, `logs`, `app_install` / `app_install_status` / `app_info` / `app_terminate` / `app_uninstall`, `open_url`. Locks are per device (`'*'` for settings, stop-all and idle); `describe_ui`, `wait_for`, `logs`, `app_info`, `app_install_status` and Agent screenshots run without the lock and never change the device.
- Input (`node/input.cjs`) uses one `baguette input` session per call and only the documented gesture envelopes (`tap`, `swipe`, `touch1-*`, `touch2-*`); a rejected `down`/`move` is followed by an `up` so no finger stays down. Coordinates are converted from view points to native points (`node/geometry.cjs`, same rotation table as the viewer). iPhone Duo's unfolded panel: SpringBoard's AX frames are turned a quarter from the framebuffer (measured on iOS 27.1), app frames are not; detection uses SpringBoard's blank root label or frames past the native width.
- New fixed-path child processes, all with argument arrays and no shell: `/usr/bin/osascript -l JavaScript node/image.jxa.js|node/sheet.jxa.js <files> <json>` (AppKit drawing only: rotate, scale, clip corners, grid, contact sheet; reads and writes files under the plugin's data directory), `/usr/bin/plutil -convert json` and `-extract CFBundleExecutable raw` (Info.plist), `/usr/bin/rsync -a --delete [--dry-run --itemize-changes] <built .app>/ <installed .app>/` (only into the installed bundle that `simctl get_app_container` reports for the same bundle id on this private set; the app is terminated first and the executable hash verified after), `xcrun simctl --set <private set> spawn <udid> log show|stream`, `terminate`, `uninstall`, `privacy`, and Baguette `screenshot`, `stream` (MJPEG frames for `capture`), `chrome layout`, `orientation`, `hinge`, `interface`, `network`, `location`, `status-bar`, `openurl`. No network access is added; `network` conditioning is Baguette's injected `VirtualNetwork`, already shipped.
- `logs` reads `~/Library/Logs/DiagnosticReports/*.ips` only for files that name this device's UDID and the requested process, returns exception, termination reason and up to 14 frames; no report is copied or uploaded.
- Screenshots and captures are written under `BaguetteCindy/screenshots` and `captures` and pruned after a day. Agent screenshots are returned as paths, and attached inline on hosts that accept images in plugin tool results.
- `manual/workflow/MANUAL.md` is the Agent manual (workflow, build recipe for private devices, verification principles, recovery); the viewer's capability and side-effect disclosure moved from `launch_app` to the `viewer` tool description and the manual.
- Verified on a separate scratch device set (Xcode 27.1; iPhone 17 Pro iOS 27.0, iPhone Duo iOS 27.1): tap by text and identifier, scroll-to, back swipe, Unicode typing, wait for element / stable screen, capture of an app launch and a game transition, landscape and Duo-inner screenshots and taps, posture changes, dark mode / clean status bar / privacy grant, logs, install skip / sync / full of a 6.4 GB game bundle (identical build skipped in 3 s; full install 26–77 s).

## Games, typing and waiting (0.1.26, 2026-10-22)

No vendored file changes. Driven by replaying a past iPad game task (character creation in Torchlight II) through the plugin: paste did not reach the game's name field, `keys` rejected `t` and `shift+T`, the Pinyin input source composed typed letters into candidates, `wait_for stable` never returned on an animated menu, and every coordinate tap paid a 2 s screen probe.

- Text on screens without accessibility is read with Apple's Vision framework on this Mac: `/usr/bin/osascript -l JavaScript node/ocr.jxa.js <screenshot> <json>` (`VNRecognizeTextRequest`, accurate level, zh-Hans and en-US; the fast level garbles CJK). It reads a screenshot the plugin just wrote under `BaguetteCindy/screenshots` and deletes it afterwards; nothing is sent anywhere. Used by `describe_ui` (when the tree is empty), `tap text=` and `wait_for text=`.
- Typing key by key uses the documented `type` and `key` envelopes of the same `baguette input` session (US-keyboard characters only). The active input source is read with `xcrun simctl --set <private set> spawn <udid> defaults read com.apple.keyboard.preferences KeyboardsCurrentAndNext`; a non-English source is switched with Ctrl+Space and left on English (iOS writes the switch about 2 s late, so switching back would make the next call read a stale value). Paste stays the default in apps with accessibility.
- Coordinate input passes `--expected-screen` (Baguette's own check) with the screen the points were planned on. A cached screen is re-confirmed the same way, by an input session that sends nothing (about 0.3 s instead of a 2 s `describe-ui` hit-test probe). Since 2026-12-23 a device with one panel is confirmed with `simctl io enumerate` instead; see "Shared processes for the Agent". A screen turned since the model last looked is refused with `SCREEN_CHANGED`.
- `wait_for stable` compares small PNG frames (`baguette screenshot --scale 6`, decoded by `node/pixels.cjs` with `zlib` only) and accepts change below a tolerance, optionally within a region; an unmet wait returns `met: false` with the screen attached instead of an error. Boot and launch screenshots wait past single-colour launch frames.
- Verified on the scratch device set (iPad Air 11-inch M2, iOS 27.0, Torchlight II debug build): OCR of the menu and character screen (0.35 s per read after the first), tap by OCR text, typing into the game's name field with Pinyin active, waits with tolerance and region, coordinate taps 0.57 s (from 2.6 s).
- Follow-up from a second replay (230 s, from 487 s) and an App acceptance run on iPhone (0.1.26, same day): `until` on `tap` / `gesture` / `type_text` waits for text instead of a guessed settle; a coordinate tap on text just read off the screen returns a `hint`; `devices` and `environment` no longer wait behind another device's lock; `app info` ignores attribute-only differences (installd resets dylib permissions), so a fresh full install reports `matchesLocal: true`; `logs` strips ANSI colour codes and `match` sees subsystem and category; `set_state` with nothing to change reports appearance, contrast and text size (`baguette interface <what>` without a value reads it).
- Keyboard: any key event (paste's Cmd+V included) makes iOS treat a hardware keyboard as attached and hide the on-screen keyboard for the rest of the boot. After keyboard input the worker writes `HardwareKeyboardLastSeen = false` in the device's `com.apple.keyboard.preferences` (3 s later; iOS writes it late) so the keyboard shows again after a restart, and `type_text method=touch` pastes through the edit menu by touch only (verified on iOS 27.0: Chinese and ASCII text pasted, keyboard stays up). On a cold boot the worker writes `DidShowContinuousPathIntroduction = true` there so the slide-to-type card does not cover the keyboard. Both are simulator preferences of the plugin's private devices.

## Shared processes for the Agent (2026-12-23)

No vendored file changes. macOS WindowServer keeps Mach ports for every process that ever connected to it and never frees them; at about 306,000 the login session is ended. In 0.2.10 `describe-ui` and `input --expected-screen` each connect once per process (`input` without the check, `screenshot`, `press`, `chrome layout` and `stream` do not), so one process per Agent action added up.

- **Reads** (`node/shared-reads.cjs`) go through the `baguette serve` that the viewer and Live Screen use: `describe-ui.json`, `screenshot.jpg|png`. Anything but a clear answer falls back to the one-shot command. A server only reads ever used stops 120 s after the last one.
- **Operations** (`node/input-sessions.cjs`) use a kept `baguette input` process per device, not the server: neither of the server's input routes (`/simulators/:udid/stream`, `POST /simulators/:udid/input`) has the `--expected-screen` check. `InputScreenGuard` re-reads the screen inside the `input` process before every contact it puts down or moves, for as long as the process lives; it never blocks an `up`. Keys and buttons use a second process without the check.
- A session is reused only for the same expected screen and the same boot of the device, never by two callers at once, and never after a failed envelope. Nothing written is ever sent again; a finger that may still be down is lifted by a new process that sends only the `up`.
- Taps and swipes are sent as `touch1-down/move/up` with the timing of Baguette's own `tap` and `swipe`, so that a refused first contact proves that nothing was sent.
- **Still one process per call**: on foldables screenshots, waiting frames and buttons (the server's panel choice can be up to 10 s old, `SharedHinge`); explicit PNG and desktop/clipboard exports, because the server's pictures pass through a JPEG; the first `chrome layout`; `capture`'s stream; `open_url` and `set_state`.
- When upgrading, check again: which commands connect (`log show`, subsystem `com.apple.SkyLight`, "New connection", by PID), that `InputScreenGuard` still runs per contact, the acknowledgement of a refused contact, and the `describe-ui.json` answers.

### Foldables: which screen is lit (2026-12-25)

No vendored file changes. Checking a remembered iPhone Duo screen ran `input --expected-screen` with nothing to send, twice per screenshot, and each run connected to WindowServer. `connectedScreen()` in `node/agent.cjs` now reads the two things that check itself reads: `simctl io <udid> enumerate`, and the hinge through the bundled tool, `xcrun simctl --set <private set> spawn <udid> vendor/baguette/Baguette_Baguette.bundle/HingeControl/HingeControl read-angle`. That verb only reads CoreMotion and exits; it registers no input service. Baguette already ran the same two commands as its own children, so there is no new executable, permission or endpoint, and one process fewer.

- The rule is Baguette's: 90° and above lights `primary-1` (`HingeAngle.openBoundaryDegrees`, `IntegratedPanel.named`). Both name the same screen on iPhone Duo (iOS 27.3, Xcode 27.1) in 3 postures × 4 orientations, on the Home Screen and in Safari.
- Without a hinge sample, a known orientation or exactly two panels it decides nothing, and the one-shot check and then the one-point `describe-ui` run as before. Touches keep Baguette's own check inside the `input` process.
- Considered and not used: a kept `input` process checks only when it is about to send a contact or a scroll; the server's `describe-ui.json?x=1&y=1` is live (it does not use `SharedHinge`) but took 2–4 s against 1.1–1.5 s for the check it would replace; a kept `HingeControl watch-angle` reports changes only, so its silence cannot tell an unmoved hinge from a reader that stopped receiving samples.
- When upgrading, compare `foldableScreen()` with the `screen` of `describe-ui` in every posture and orientation, and check that `read-angle`, the 90° rule and the panel names are unchanged.

## Upgrade checklist

1. Download the release archive and `https://api.github.com/repos/tddworks/baguette/tarball/<tag>`; record both SHA-256 values (the release one must match the GitHub asset digest) and check the source tree equals `git archive <tag>`.
2. Review the upstream diff since the last tag for new routes, hosts, downloads, injected code and `simctl` calls without `--set`; extend the proxy blocklist and this file.
3. Apply `vendor-web.patch` to the release `Web/` with context (`patch -p1`, no offsets or fuzz accepted silently); regenerate it if a hunk moves. Ship the result in `vendor/baguette/Baguette_Baguette.bundle/Web/`.
4. Rebase `vendor-native.patch` (drop hunks upstream has merged), update the expected SHA in `native/build-baguette.sh`, run it, then `node native/inventory.mjs --write`; update `binary-dependencies.json` for the new archive.
5. `node --test .tests/cindy-simulator.test.mjs .tests/plugin-contract.test.mjs`, then `node .tests/baguette/real-simulator-smoke.mjs --foldable` (throwaway device set; boot, flat and 3D streams, describe-ui, screenshot, tap/swipe/press, keyboard helper, clipboard, shake, status bar, rotation, hinge).
6. Re-run the 3D leak and idle-cost measurements if `Infrastructure/Render`, `Stream` or `Server` changed; adjust the recycle budget or the hidden frame rate when the numbers move.

## Repository binary-size gate

The unchanged nine USDZ files are portable model data, selected by exact path from the same SHA-pinned official archive through `binary-dependencies.json`. Only these resources use the shared-platform declaration; no native executable or dylib is declared portable. All model bytes remain in the self-contained package, with no runtime download. Native code remains explicitly macOS arm64-only. The stable `vendor/baguette/` path avoids version-directory churn.

The host release binary is built with whole-program LTO (`--experimental-lto-mode=full`) and Swift `-Osize`, stripped with the standard Xcode tool and ad-hoc signed; no feature is removed. LTO brings 0.2.7 from 9.86 MB to 7.94 MB, so tracked binaries total about 8.95 MB. `native/build-baguette.sh` records these exact steps. The source tag retains a stale `baguetteVersion` constant (0.1.61); the shipped source patch stamps 0.2.7 so `environment` reports the actual upstream version. The 10 MiB repository gate and six-platform dependency rule are unchanged.

## Review follow-up

`screen-pieces.js` chooses the closest rendered quad for off-screen drag coordinates, preserving the appropriate Duo half instead of always using piece zero. Tests exercise both halves, reversed piece order, single-screen and empty-screen input. The private-set clipboard fallback reads back exact UTF-8 bytes with `simctl pbpaste` before Command-V; mismatch or unreadable contents return `unknown` without pasting. Readback preserves whitespace and never includes clipboard contents in failure messages.

Live `screen_quad.litPanel` changes now notify the page input mapper, synchronizing primary/portrait and secondary/landscape-left before subsequent taps or drags. Duplicate metadata preserves manual rotation; obsolete stream callbacks are rejected. The callback survives model/retry attachment. A production-stream/page-mapper regression covers opening, closing, manual rotation, invalid panel names and stale streams.

Panel-switch synchronization also updates `Sim3DPanel.interfaceOrientation` through its existing setter, so subsequent camera messages and the page rotation cycle agree. The regression exercises actual camera serialization after manual rotation and folding, including a later camera update that must not restore the old orientation.

0.2.22: a panel switch keeps the book where it is held instead of resetting it upright. For the same hold the unfolded panel's orientation is one step ahead of the cover's in the rotation cycle (upright: cover portrait, panel landscape-left), so unfolding advances the page orientation one step and folding steps it back. Before, a turned cover unfolded into an upright book while the guest kept the turn (`describe-ui` reported `portrait-upside-down` for the panel), leaving its picture sideways in the book. The same relation fixes two writers. The `/orientation` route sets the device orientation, which the unfolded panel reads one step further on (device portrait → panel landscape-left, verified for all four values), so the rotate button on the unfolded panel now sends the step before the panel orientation it shows; before, every turn while unfolded left the guest a quarter turn behind the book. And the viewer opens a foldable at the orientation the existing `/hinge` read already reports, rolling the book to it, instead of drawing it upright over a turned guest; without a valid reading it stays upright. Verified on Xcode 27.1 iPhone Duo: page and guest orientation agree after unfolding a turned cover, through a full turn each way while unfolded and after reopening the viewer on a turned unfolded book, and taps open Safari on the turned unfolded panel and Settings on the turned cover after folding back. `viewer-stage.js` (Cindy's own) animates the controller's rotate buttons on foldables: the last 3D frame turns about the book's centre with the iPhone chrome's curve while the already-rolled stream waits underneath, then fades in.

## Android backend 0.2.0 (2026-10-23)

`native/android-deps-lock.json` pins npm artifact versions and integrity hashes. `native/build-android.cjs` bundles only required code and emits `vendor/android/packages.json` and full notices. `vendor-inventory.json` records the resulting files, WASM and English/Simplified Chinese models. Rebuild in a separate directory: copy the package and lock files to package.json/package-lock.json, run `npm ci --ignore-scripts`, then `node native/build-android.cjs <directory>`.

The new first-party SDK installer has a single autonomous HTTPS target: `dl.google.com/android/repository/`, including redirects. It reads stable catalogs, requires explicit plan ID and license acceptance, verifies length/checksum, rejects archive traversal and external symlinks, and renames into its own SDK directory without overwriting existing SDK components. Google emulator executables and images are downloaded only after consent and are not part of this `.cindy`.

The new first-party gRPC schema is a wire-compatible subset of official Emulator 37.1.11's `emulator_controller.proto`. It connects only to the discovered loopback endpoint of a private AVD, authenticating with that emulator's token. The token never enters tool results. The HTTP viewer checks Host, Origin and random capability; guest data travels only within that loopback view unless the task requests an image attachment. ADB verifies the exact AVD name each call. Host execution uses fixed command arrays, and remote shell arguments are individually quoted.

OCR uses pinned Tesseract WASM with bundled models only; the adapter refuses network fetch/cache writes, fixes Emscripten's C locale, terminates each worker and bounds recognition time. Upstream Tesseract/Emscripten contains its generic WebAssembly loader and runtime code generation; protobufjs generates codecs from the plugin's fixed schema. These are reviewed runtime behavior, not arbitrary downloaded code evaluation. The image supplied to OCR cannot choose a script, worker path, language download URL or executable. The Node worker has no managed service credentials.

Actual Android smoke ran on Apple Silicon/API 36. Windows/Linux SDK path selection is covered by tests, not physical-host acceptance. At that historical 0.2.0 check, Forge rejected locale.taskView. The 0.2.7 Forge package now validates and installs in isolated Cindy Dev; production/Beta installation remains unverified.


## Android interaction parity 0.2.7 (2026-10-24)

No third-party dependency version changed after the Android baseline above. Wheel and pinch reuse authenticated emulator touch RPCs; clipboard access is explicitly initiated by paste/copy or the viewer menu. Clipboard contents are not logged or persisted by the adapter.

File upload uses the existing exact loopback Host/Origin/capability boundary and an already-open private device. It accepts only documented extensions, streams at most 128 MiB into owner-only random temporary files, invokes the same APK job/media-import path as Agent tools, and retains an asynchronous APK upload until its job settles. Media uses generated guest filenames, verifies byte size after ADB push, and preserves the destination and partial execution details if scanning fails. Abandoned temporary uploads use the existing one-day artifact cleanup.

Continuous recording is browser-local canvas/MediaRecorder work; it adds no host execution, network destination or audio permission. The viewer limits recording to five minutes/128 MiB, stops capture tracks/timers after recording, and exports a local WebM. Rotation keeps a fixed recording canvas with letterboxing. Leaving a recording viewer requires saving first; no persistent recovery mechanism is introduced.

Agent parity reuses shared per-device locks, busy/job results, viewer readiness, foreground activity ownership, and partial/unknown execution vocabulary. A failed installed-APK fingerprint comparison is never treated as an absent or stale app: automatic installation stops and asks the Agent to inspect; explicit full install remains available. Device switching only changes selection and never starts, stops or transfers apps implicitly.


## OCR packaging follow-up 0.2.8

The three unchanged portable OCR resources (WASM plus English/Chinese model gzip files) now use the repository's existing `binary-dependencies.json` build-input mechanism instead of contributing to tracked binary totals. Each official npm tarball is pinned by SHA-256 and additionally verified against the lockfile's SHA-512 integrity; each selected member is byte-identical to the 0.2.7 installed resource and the vendor inventory. These resources are shared across platforms, contain no host-native executable, and remain inside the final self-contained `.cindy`. There is no runtime download or new build hook.

## Streaming performance 0.2.23 (2026-10-24)

Measured before and after on the same Mac (M5 Ultra, Xcode 27.1, iOS/tvOS/visionOS 27.0, Emulator 37.1.11, API 36 arm64); the full table and method are in the PR.

`vendor-native.patch` adds three source changes and their tests on top of the version stamp and the 3D background fix. The full upstream suite passes (2555 tests in 306 suites).

- `StreamFrameSchedule`: emissions keep an ideal cadence (previous slot + 1/fps) instead of restarting from each late timer fire; a stream more than one interval behind restarts its cadence rather than bursting. iPhone H.264 at a requested 60 fps went from about 45 to 58 fps.
- `StreamFrameSchedule` / `StreamFramePump`: optional bounded repeats (`settleRepeats`) with a `settle` delivery for the final repeat and `revive()` to re-send the latest frame once.
- `AVCCStream`: drops unchanged SimulatorKit surfaces before pacing with the existing `SeedFilter` (rendered 3D screens are not filtered: GPU writes may reuse a surface without a new seed); repeats only six times after a change, the last as a forced keyframe, then sends nothing; a keyframe/snapshot request or a scale change re-sends the latest frame once. An idle iPhone stream went from about 45 fps and 10% CPU to no frames and under 1%. Each WebSocket session still owns its stream, so a new viewer gets an immediate keyframe on a still screen.

Rebuilt with `native/build-baguette.sh` from the same verified v0.2.10 source archive. `vendor/baguette/Baguette` SHA-256 `09550039ec4e03d300502d705698e0958ed637b605a7423fd8b4f46b8e54ca59`, 8,005,840 bytes; HingeControl rebuilt byte-identical. No route, host, download, injected code or `simctl` call changed; Web files are unchanged.

First-party changes:

- `native/android-encoder.m` (new helper, built by `native/build.sh`, ad-hoc signed, arm64): maps one viewer-owned frame file read-only, converts RGB888 to BGRA with Accelerate and encodes H.264 with VideoToolbox (hardware, low-latency rate control, no reordering). Reads commands on stdin, writes length-prefixed frames on stdout. No network, no other file access, never writes the shared file; exits on end of input.
- `node/android/stream.cjs`: the viewer creates an owner-only temporary directory, sizes the frame file to the longer edge squared ×4 bytes, and asks the emulator to stream RGB888 there (`ImageTransport` MMAP, `file://` URL, explicit size). Emulator 37.1.11 writes pixels only for an explicit size, and a bare path crashed one test emulator with heap corruption, so both are fixed in code. The file is deleted when the stream ends. At most one frame is in flight; a quiet screen ends on a keyframe. Display rotation is polled once a second instead of two adb commands per frame. One encoder failure reconnects; two within a minute switch new streams to PNG.
- `node/android/grpc.cjs`: adds the `ImageTransport` field and an `unbounded` mode for viewer streams that requires an abort signal (no 30-second restart).
- `node/android/devices.cjs`: launches with `-gpu host` and retries once with `-gpu auto` if the emulator exits during startup; reports the selected renderer from the emulator log. Before launch it starts adb and copies the user's adb key into the private emulator home, because on a Mac without `~/.android/adbkey` the emulator generated its own key and the device stayed `unauthorized`.
- `node/platform-stage.js`: Apple TV and Vision Pro use H.264 when WebCodecs exists, MJPEG otherwise or after two decoder failures, and drop to 2 fps while hidden.

## SimSlim service catalog 0.12.2 (2026-10-27)

Only the 15 category IDs and 168 unique Labels entries from upstream profiles.go are translated to vendor/simslim/profiles.json. AlwaysEnabled entries are excluded (assistantd, gamed, sharingd remain untouched). Saving subtracts the union of widgets/siri/icloud/store/pim/web/photos/connectivity/other labels, leaving exactly 56 managed disabled labels. Minimal uses all 168. No upstream executable, watch, disk cleanup, download, shell or network code is bundled. MIT text and source hash are in THIRD-PARTY-LICENSES.txt. The source archive previously verified for the live experiment has SHA-256 7c577033112c0cff1a02d2719c39ac39f4c01930bc3d6e225fa0bd2ce689734d; profiles.go SHA-256 is 289a52ba2b906f40e6980c966c8b236ab8dc0c12a0b101d84af996c55a0580eb.

The adapter operates only after core validates the exact UDID in its private set and checks an iOS runtime. Under the existing operation lock, it merges fixed allowlisted labels into that stopped device's launchd override file via fixed /usr/bin/plutil stdin, then atomically replaces it after a fresh shutdown-state check. No user-provided label, command, path or option is accepted. Directory ownership/mode and symlinks are checked; other labels survive. Standard re-enables only catalog labels. No global Xcode preferences change; no new Host permission or endpoint is added. External simulator controllers racing the final shutdown check remain outside the plugin lock; do not operate the same private device externally during startup.

Native contacts follow-up (2026-10-27): opt-in atomic cindy-trackpad DOM events avoid Chromium touch ACK delay and single-finger prelude. The existing standard-touch fallback and backend permissions are unchanged. Both Android and iPhone update a complete contact sample before transport.

Native two-contact dispatch (2026-10-27): touch2 and canned two-finger paths now use one IOHID digitizer hand collection with two stable child identities. The wrapper header bounds routing/edge patches for all contact records. Single-touch target and edge behavior remain covered by native regression tests. No new capability, entitlement, endpoint, network host or injected dylib. Rebuilt from the SHA-pinned v0.2.10 archive with the existing LTO build flags. Baguette SHA-256 ed41535347ff763f702b2eee17f11b6e6823b39249cc2c5958bebbc19362df77, 8005808 bytes. UIKit acceptance: 157 pinch updates with two contacts, immediate reversal; this does not establish physical trackpad or end-to-end video latency.

Interactive transport (2026-10-27): disable TCP Nagle batching on accepted native HTTP/WebSocket connections and both ends of the existing Node WebSocket proxy. Authentication, origins, opened-device checks, and framing are unchanged. The real-socket regression observed TCP_NODELAY=0 before and 1 after. Native Baguette SHA-256 c713d39ea18266ead96a9f7e4b934868674cdcbf5a900bdbf0e0f109faa2fef0, 8005824 bytes; source and tests included in vendor-native.patch.

Gesture-boundary follow-up 0.2.58 (2026-10-28): the iPhone wheel source bounds pan translation for both visible contacts together, consumes offscreen travel, and clears a superseded idle timer on kind changes. Android applies the same edge rule and preserves start/release snapshots in its existing input queue. No new executable, endpoint, permission, credential or autonomous access. Vendor-web patch and inventory updated; source regressions and real Electron DOM/HTTP backpressure checks pass. This follow-up did not rerun physical trackpad/device acceptance; see docs/simulator-gesture-verification.md.

## Physical continuous input/video 0.3.10 (2026-10-29)

pymobiledevice3 11.47.0 official PyPI release, project source
https://github.com/doronz88/pymobiledevice3. Exact transitive versions and official
PyPI wheel SHA-256 values are in node/physical/realtime-requirements.txt. Runtime
installation uses Xcode/system Python in a private venv, pip --isolated, explicit
https://pypi.org/simple, --only-binary=:all: and --require-hashes. Only PyPI/index
and files.pythonhosted.org wheel downloads; no unpinned updates, sdist build
scripts, user pip configuration, global packages, shell commands or credentials.
Source imports reviewed: native_tunnel.py, remotexpc.py, core_device/display_service.py,
screen_stream.py and hid_service.py. Native tunnel uses the selected paired serial,
macOS libxpc and fixed local system inspection commands; no privilege escalation,
remoted suspension or new pairing. Upstream native-tunnel/remoted coexistence is a
known compatibility boundary; outages retire the generation and never replay input.

The separate GPL-3.0-or-later Python helper reuses RTP depacketization, hvcC framing
and RTCP receiver reports only; it does not invoke the upstream serve() entry.
No upstream UI, audio capture, clipboard, accessibility settings, HTTP server or
queued HID worker is started. Node authenticates the existing loopback viewer,
selects CoreDevice identities, and passes a fixed configuration over stdin. Video
and command acknowledgements are bounded binary stdout messages. Pointer moves
coalesce on the client; the helper directly awaits HID sends. Dispatched means
transport delivery, not independently observed UI success. On lost acknowledgements
release/cancel and retire the connection, never resend the user action. A 1.5-second
contact lease covers dead viewers; closing stdin also releases. Screen changes
retire the generation. Only owned sockets/services are closed; the negotiated
20-second RTCP timeout expires device media, avoiding global stop of other clients.
No screen recordings or text-input content are written to runtime logs.

Integration follow-up 0.3.20: Xcode Python 3.9 lacks asyncio.sock_sendto;
the helper supplies a nonblocking IPv6 datagram adapter for the pinned
_KernelUdp implementation. This keeps RTCP receiver reports and RCTL feedback
working on the runtime actually installed by the plugin. The helper monitors
both media receiver and feedback task completion. Short, owned device power
assertions keep an unlocked display awake; no unlock or Auto-Lock setting is
changed. At most the final 4 KiB of helper stderr is retained per device in the
private runtime directory for connection diagnostics, without input content.
Concurrent startup is shared per device. Exit retires readiness immediately,
even if inherited pipes remain open, and late packets cannot resurrect it.
Quiet video gets a longer idle budget; the first input starts its own bounded
response budget, which repeated input cannot extend. No gesture is replayed.

Agent integration 0.3.21: PyAV 15.1.0, official PyPI macOS CPython 3.9 wheels,
BSD-3-Clause (https://pypi.org/project/av/15.1.0/). Exact wheel hashes are pinned
in realtime-requirements.txt; no source builds or additional package hooks.
The isolated helper decodes the already-owned HEVC stream using CodecContext,
retains only the latest decoded frame, and encodes JPEG on snapshot requests.
It never opens URLs/files through FFmpeg or starts audio/recording. PyAV and its
bundled native libraries stay in the private runtime; no binary is vendored.
Agent contact ownership shares viewer exclusion and releases after 30 seconds
without a further touch phase; helper heartbeats preserve the live contact only
within that lease. Disconnection/uncertain sends never replay user input.
