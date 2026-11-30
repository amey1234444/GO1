# GO1 0.27 development update

This update builds on the verified v0.26 offline speech and central cloud provider implementation. It is an independent GO1 product; it does not reproduce GO Client's proprietary services or claim complete feature parity.

## Features and capture

Settings → Features controls screenshots, cloud AI, live guidance and an optional Command+Shift+S screenshot shortcut. The shortcut is off by default. Main-process checks enforce disabled features, and changes are blocked during recording/processing. Disabling cloud AI signs the device out. Settings persist across restarts.

A requested screenshot temporarily hides GO1's own windows, then restores their prior visibility. The resulting image remains local until the user reviews/crops it and explicitly requests analysis. macOS screen-recording permission is still required. This is not an invisibility or proctoring-bypass guarantee. HackerRank Desktop App Mode blocks screenshots and other apps; GO1 is intended for permitted practice and authorized assistance.

## Unattended installation

The DMG includes `install-go1.sh` and `INSTALL.txt`. Run the script explicitly using Bash. It copies the app without a graphical installer or automatic launch; no elevation, Gatekeeper removal or permission grant is performed. `--replace` is required for an upgrade, and existing preferences remain intact. Installation failures restore the previous app when possible. First-run feature defaults use `--enable` / `--disable` with comma-separated names: screenshots, cloudAI, liveGuidance, captureShortcut.

## Performance

Settings displays the most recent guidance/image response's first-text and total duration separately, with no prompt or answer stored in the metric. Stop & mask clears these transient metrics. Companion audio-level updates no longer repeatedly parse unchanged rich-text answers. Bundled speech processing remains offline with a persistent worker.

Target hardware supplied by the user: M5 Pro, 16 GB RAM. No timing measured on that physical machine is claimed. Speech processing and cloud response times must be measured separately; cloud timing depends on the selected provider, model and connection. Actual mic/system-audio permission flows need hardware testing.

## Website

The release website has an original public product page, a light authenticated download/admin interface, paginated release and build history, and links to failed workflow steps. API keys remain encrypted on the server. Download authentication does not prevent installation of an already copied DMG. Production signing/notarization and individual customer accounts/billing are separate launch requirements.

## Validation

Unit tests cover invalid feature settings, main-process restrictions, shortcut registration, timing failure/cancellation and late completion after masking. Electron UI checks exercise real controls. Packaged macOS checks install using the bundled helper, verify its signature, reject accidental replacement, upgrade explicitly and preserve defaults before testing speech, vision and session recovery. CI results apply only to their exact tested commit.
