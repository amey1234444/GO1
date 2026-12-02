# GO1 0.29: local document import and optional automatic guidance

## Added

- Import PDF and DOCX preparation materials alongside TXT/Markdown. Text extraction stays on the device and is reviewed before saving. The document itself is not uploaded; selected reference excerpts can be included in consented AI requests.
- Sandboxed, temporary parser window, no native bridge, blocked network access, no HTML rendering of imported content, 8 MiB input, 100 PDF pages, 100,000 extracted characters and 30-second timeout. DOCX preflight limits entries and actually bounds decompression, including forged expanded sizes. Image-only PDFs require OCR elsewhere; encrypted files are unsupported.
- Optional automatic question guidance with separate session consent, 1.6-second debounce, normalized question deduplication, 15-second minimum interval and 20-attempt session cap. Errors consume the cap. Cancel/Stop/Stop & mask disable automatic guidance. Manual question edits suppress automatic requests.
- Live microphone + system audio now travels through independent VAD streams with a shared serial Whisper worker. Overlapping segments retain Microphone/System audio labels. System-channel questions drive automatic guidance in this mode.
- Capture reconnect builds replacement audio nodes before swapping them and restores the previous graph on failure.
- Electron updated to 43.8.13. Parser runtime files and licenses are generated from exact locked dependencies; development dependencies are excluded from the packaged ASAR.

## Scope and remaining differences

Source attribution is **not full speaker diarization**: several speakers on a system-audio channel still share one label. Imported mono recordings do not gain speaker identities. Record-first audio still uses a mono mix. No speaker embeddings/model are bundled in this increment.

Automatic detection is a text heuristic, not GO Client's private server pipeline, and may miss or misclassify questions. It requires recording and AI-use permission; it is off after the session stops. Cooldown/session-limit skips remain available for manual requests. Network/provider latency cannot be eliminated.

No claim of complete GO Client parity, universal invisibility, proctoring bypass, zero latency or notarization. This version retains ordinary macOS permission prompts and existing explicit capture/management consent.

## Verification

- Local syntax checks and 213 automated tests pass, including malformed DOCX, forged decompression sizes, automatic request budgets and queued source cancellation.
- Actual PDF/DOCX parser checks are included in Linux Electron UI and packaged Mac validation. Packaged Mac smoke adds independent real Whisper recognition for both source labels.
- Local GUI execution is blocked by the execution environment's Unix socket restriction. Current-head GitHub Actions results must be checked before distributing this version; earlier 0.28 workflow results do not validate it.
- The dependency audit also reports pre-existing Forge/build-tool transitive advisories. The runtime Electron patch does not establish an entirely clean build dependency audit.
- Physical M5 Pro / 16 GB, live microphone/system permission handling and meeting receiver visibility still need hardware testing.
