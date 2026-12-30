# Cvit Speech changelog

## 0.2.0

- Add an optional streaming entry point for long audio and video attachments.
- Allow applications to set attachment, microphone and native file limits.
- Demonstrate continuous dictation across segment boundaries.
- Package the browser SDK for npm without weights or demo dependencies.

## 0.1.0

- Support continuous editor dictation with bounded audio buffering and segment callbacks.

- Expose stable words, confirmed deltas and revisable previews in the live API. Include a standalone microphone example.
- Adapt parallel recognition to measured throughput, remembered device preferences and host-reported UI pressure.
- Reuse verified cached models across compatible Reader builds.

- Added opt-in parallel attachment recognition with up to four workers, ordered timestamps and cache-only helper initialization.

- Count only missing assets during downloads. Reuse decoded overlap and batch contiguous long-file windows while prioritizing seeks.

- Added automatic CPU adaptation, manual decoding profiles, cancellable attachment progress and playback-prioritized word timestamps.
- Split the optional browser audiobook decoder into its own example package. The SDK has no npm runtime dependencies.
- Included browser integration documentation for encrypted media clients. Narrow device checks and distribution conditions are documented separately.

- Added a shared Rust core for the native executor and browser adapter.
- Built the browser WASM from pinned TinyASR sources. The shared core handles audiobook window boundaries.
- Moved native audiobook transcription, server demo progress, the SQLite coordinator, and queue workers to Rust.
- Separated browser examples from adapters. Builds bundle component licenses, and the audit identifies the exact source of Silero VAD v6.3.

## 0.0.1 (local prototype)

- Added local transcription for WAV, Ogg Opus audiobooks, and live dictation in Ukrainian and English.
- Added an experimental server queue and TXT, JSON, SRT, and WebVTT exports.
