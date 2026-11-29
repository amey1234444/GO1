# GO Client comparison and GO1 workspace changes

Reviewed 29 November 2026 against the supplied GO Client 2.0.11 ARM64 installer, SHA-256 `059ff75f28b7604966a800493c3c05c52aeebdf28ee1ccafed28a39e5c7a3b54`. It matches the previously extracted package; existing inventories remain applicable. This is static inspection, not a logged-in test of the original cloud product. No recovered code, private credential, or branding asset is included in GO1.

## What happens to audio and AI requests

The original native audio bridge exposes microphone and system channels, selected devices, PCM frames and voice activity information. Its agent opens an authenticated streaming transcription session and sends binary PCM. The bundled agent maintains conversation/context state and separate draft, final and screenshot answer flows. The client package does not establish the current server-side provider, model routing, prompts, latency or account entitlements. A working copy of those private services cannot be obtained from the DMG alone.

GO1 intentionally keeps speech offline, as requested: microphone or Mac playback → AudioWorklet/16 kHz PCM → bounded voice segmentation → bundled persistent Whisper server → transcript. The app includes the checksum-pinned Base Compact multilingual speech model. The new combined-input option independently acquires microphone and system playback, mixes them at half gain, and passes one stream to the same speech pipeline. It is **not** speaker diarization or GO Client's separate-channel native implementation. Headphones reduce the chance of recording playback twice through the microphone.

For an explicitly requested AI answer, GO1 sends a role profile, recent transcript, question, answer preferences and bounded excerpts from selected preparation materials to local Ollama `/api/chat`. Only selected materials are eligible for the local lexical retrieval (6,000-character excerpt budget); this is not an embedding-based document index. Reviewed images use `/api/generate` with an installed vision model. Text/vision models remain separate from the bundled speech model. Cloud mode now sends approved requests through the authenticated GO1 portal; an administrator selects OpenAI, Groq, OpenRouter, Claude, Gemini or a custom OpenAI-compatible endpoint and model. Provider keys are encrypted server-side and never returned to desktop users. Local Ollama remains selectable. The stream reader distinguishes completed, empty, truncated, cancelled and stalled output. Practice feedback now also accepts a final JSON record without a newline and cancels blocked reads.

## Implemented additions

| Area | GO1 behavior |
|---|---|
| Preparation | Local resume/knowledge text library; create, edit, delete; TXT/Markdown import or pasted text; select up to eight materials per role |
| Target roles | Save, load, update and delete multiple role setups; preserve language, model, job context and answer preferences |
| Session records | Explicitly save completed transcripts with segments, date, duration, profile and feedback; search, open, export JSON and delete |
| Answer controls | Brief/balanced/detailed, talking points/structured/direct answer, conversational/formal/technical tone, additional preferences |
| Rich answers | Safe headings, lists, bold, inline code and fenced code in workspace and companion; no raw HTML execution or automatic external resources |
| Audio | Microphone device picker, bounded local sound check, combined microphone + Mac playback, cleanup on permission failure/end/privacy/reconnect |
| Privacy | New screens clear immediately on Stop & mask; IPC checks privacy epochs; saved records remain on disk unless deleted explicitly |
| Persistence | Serialized, bounded, atomic local workspace writes; malformed storage is preserved and reported; restart does not start recording |
| Cloud administration | Separate administrator login on `/admin`; encrypted provider keys; device-scoped sign-in, server-selected models, streaming cancellation, separate image enablement |
| Validation | Real Electron UI workflow in CI, repeated inside the macOS packaged smoke; saved data also checked after actual app restart |

The UI uses GO1's independent components and names, with preparation and history navigation aligned to the observed product workflow. It is not a pixel-identical reproduction of proprietary assets.

## Remaining differences

PDF/DOCX parsing, semantic document indexing, the original billing/support services and proprietary model gateway, staged/automatic answers, separate-channel speaker recognition, full localization, editable global shortcuts, automatic app updates and restart-resume of a live recording are not implemented by this change. Saved sessions are reviewable; recording always needs an explicit new start. No universal capture exclusion or Apple notarization is claimed.

## Evidence and build status

The previous PR head `e7690d1eec36d9cc7772d4229bc18af95d783fd6` passed all 22 packaged checks, Windows and source CI. Older failed Actions runs remain historical evidence, not current failures. This extension adds source tests and an Electron workspace CI job; its fresh run must pass before this broader change is release-ready. UI integration uses a transcript fixture; native speech/vision inference stays covered by the existing macOS smoke. Physical microphone/TCC and meeting receiver behavior require hardware testing.

## Cloud setup

1. Open the Release Desk `/admin` page and sign in with the separate administrator account. Download-account credentials do not authorize this page.
2. Select your provider and exact model IDs, paste the provider API key, enable cloud AI, and save. A custom provider must implement the OpenAI-compatible streaming Chat Completions contract.
3. Use **Test saved provider** to make a small real request. Provider usage charges and model access are controlled by your provider account.
4. In GO1 Settings → Cloud AI, enter the download-account credentials and approve context sharing. Device access expires after eight hours or app exit. Keys are not stored in the DMG.
5. Enable image requests separately when a vision-capable model is configured. Only the reviewed image is sent when the user requests analysis. Raw audio is never sent to this service.

The adapters are contract-tested with streamed fixtures. Real paid-provider verification requires the administrator's own API key; no provider key was supplied during development. Adapter references: [OpenAI streaming](https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events), [Claude streaming](https://platform.claude.com/docs/en/build-with-claude/streaming), [Gemini compatibility](https://ai.google.dev/gemini-api/docs/openai), [Groq compatibility](https://console.groq.com/docs/openai), [OpenRouter streaming](https://openrouter.ai/docs/api/reference/streaming).
