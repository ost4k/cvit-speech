# Audiobook verification, 2026-12-04

The audiobook mode was added on the separate local origin `http://127.0.0.1:18765/`. Its Ogg Opus path has no overall 120-second or 32 MiB limit. Short WAV files and dictation retain their existing limits.

## Browser flow

Chrome DevTools MCP was already connected. The browser test used a public FLEURS sample repeated and encoded locally as a 180-second Opus file. Results after the boundary fix:

- 180 s of audio, 4 windows, 259 words, and 2 test chapters.
- 17.87 s of ASR, RTF 0.099, and 90.2 MiB of ASR WASM memory.
- Absolute timestamps and TXT, JSON, and export structure passed.
- Pause, resume, and partial export passed earlier in the same flow.
- Cancellation retained `complete: false`, kept completed words and timestamps, and rejected late results.
- The test tab's console showed no errors or warnings.

ResourceTiming on the main tab does not fully trace nested workers. A separate review of fetch and import paths and the GET-only server found that runtime dependencies load only from localhost and the code sends no audio or text in HTTP requests. The smoke test covered the public sample.

## Checks and limits

The checks included 13 Node unit tests, 2 Python static-server tests, real short-file and live ASR regressions, the 180-second Chrome audiobook flow, and pause, cancel, and export. npm audit found zero advisories. Packages and the decoder bundle are pinned. The LGPL, GPL, and provenance release conditions in [LICENSING.md](LICENSING.md) remain open.

RSS samples were taken after windows. They do not capture a continuous peak or total browser RAM. Restart after closing the tab, other devices and browsers, heat and battery use, MP3, Vorbis, chained Ogg, large WAVs, and word accuracy at every boundary remain unverified. For local files, `--resume` is available only in the CLI. The browser supports pausing the current session and manually exporting partial results.
