# Local Cvit Speech verification

## 0.1.0 local qualification

On 2026-12-30 the local browser SDK passed 36 Node tests, 12 Python
checks and the Rust core overlap test. The WASM smoke test recognized
Ukrainian, English and mixed fixtures in both file and live modes. An
isolated Chromium run fed the Ukrainian fixture through a simulated
microphone to the standalone demo and TipTap. A provisional suffix was
visible during capture and cleared on stop. A separate 3,600-step
simulation delivered all confirmed deltas with 64,000 bytes peak queued
PCM. It used a mock engine and one block per second, so it does not
measure a real hour of browser inference or WASM memory. Physical
microphones, mobile dictation and simultaneous editing by multiple
authors were not qualified by these checks.

The owner tested the previous Reader integration in Android chat (model download, sending, incoming voice recognition and recognition during recording) and Windows Chrome (cold start, cache, interruption, Ukrainian and English). These observations predate the adaptive SDK. iPhone Safari and the new mobile captions remain unverified.

Local checks exercised real WASM with public Ukrainian, English and mixed samples. An induced backlog on repeated Ukrainian speech crossed both live profile boundaries, returning 30 words over 32.31 seconds. One short Ukrainian sample produced 10 words at each file beam, with single-run real-time factors of 0.061, 0.052 and 0.050 for beams 4, 2 and 1. These are smoke checks, without representative accuracy or mobile battery measurements.

## Rust port, 2026-12-10

- WASM was built with Rust 1.91.1 and pinned TinyASR sources. Rebuilding from a fresh Windows checkout produced the same SHA-256, `085b2315ef2fe2ff03262e4543388a66899c2b9a9e4cb96229a9616379e9ab3c`.
- The Ukrainian FLEURS WAV produced the same JSON content before and after the native command moved to Rust. On a public 130-second Ogg Opus file made by repeating the sample, the native command, server progress mode, and standalone Rust queue workers returned the same 189 words and timestamps across three windows. The automatic queue run completed in three attempts and exported JSON, TXT, SRT, and WebVTT.
- Chrome 158 on Windows completed local and server processing of the same 130-second file. Local WASM took 14.5 s for ASR. The browser helper separately completed all three queue tasks. The page received a `File` created from the public local sample.
- Live dictation in Chrome displayed interim and final text and released the audio track after stopping. The source was a test `MediaStream`. The physical microphone, permission dialog, and mobile browsers still require separate verification.

Measurements were taken on a local Ryzen 9 7950X.

## Historical verification, 2026-12-04

This first round covered short audio files and dictation. Later on 2026-12-04, a separate Ogg Opus audiobook mode was added without the overall 120-second or 32 MiB limit. The README describes the current behavior and large-recording run. The measurements below record that earlier stage.

The scope was the standalone development tool, local files, and live dictation. Reader, deployment, and publication were outside the check. No GitHub remote was created. Individual smoke measurements were taken under the workstation's usual load and do not establish statistical performance.

## Environment

- Windows `10.0.26320`, AMD Ryzen 9 7950X, 32 logical CPUs, about 63 GiB RAM, one WASM recognition worker, and a single-threaded SIMD build.
- Chrome was already open and connected through Chrome DevTools MCP, with UA `Chrome/158.0.0.0`. The connection required no new permission prompt. Automated tests ran in a dedicated tab and did not read the owner's active dictation session.
- The tests used `http://127.0.0.1:18765/`, separate from other local demos.
- TinyASR API 7, commit `074a32767c4e9a1088355399156372b38ee09354`, model `en-ru-uk`, and beam 4. No new npm or runtime libraries were added.

## File transcription in Chrome

| Public recording | Audio | ASR | RTF | Allocated WASM memory |
| --- | ---: | ---: | ---: | ---: |
| FLEURS Ukrainian validation row 0 | 7.02 s | 0.536 s | 0.076 | 90.2 MiB |
| FLEURS English validation row 0 | 6.54 s | 0.500 s | 0.076 | 90.2 MiB |
| Ukrainian + 1 s of silence + English | 14.56 s | 3.981 s | 0.273 | 90.2 MiB |

All three returned text and valid timing fields. The Ukrainian proper name “Lakkha” was transcribed as “Laka”. The final browser run matched the English reference word for word. The mixed recording tests a change of language between sentences from two speakers. Within-sentence code switching, representative WER and CER, and independent timing ground truth were not measured.

The test clicked the TXT, JSON, SRT, and WebVTT export buttons and intercepted the resulting Blob without writing to Downloads. Inference and export initiated no HTTP requests. Sample selection issued a GET for the public WAV before recognition. The application's only fetch paths are pinned assets and explicitly selected public samples.

The file test also exercised `File` and `DataTransfer`, the file input's `change` event, native browser decoding, and the worker. Chrome MCP rejected local workspace uploads, so the system file picker remained untested.

Cold loading on localhost took 0.41 s in the interface with zero of three assets cached. Warm loading after reload and model preparation took 0.27–0.40 s with all three assets cached. Internet download speed was outside this measurement. The cache verifies SHA-256 on each reuse. Total browser RAM was not measured. The 90.2 MiB figure is WASM linear memory only.

## Live dictation

The browser test supplied getUserMedia with a real MediaStream generated from a public Ukrainian WAV through AudioBufferSource and MediaStreamDestination. The rest of the path used the demo's 16 kHz AudioContext, AudioWorklet, bounded queue, Web Worker, and TinyASR streaming session. It did not request a physical microphone.

- 34 interim updates were observed. The final result contained 10 words with timestamps.
- The first interim transcript appeared 1.742 s after capture preparation began.
- The stream delivered 9.216 s of audio, including test pauses. ASR compute took 5.113 s, for an RTF of 0.555. No overload occurred.
- The JavaScript PCM queue peaked at 72 KiB, including the in-flight request. WASM memory was 90.2 MiB.
- After **Stop dictation**, all test MediaStream tracks had `readyState=ended`.
- Streaming ASR made no network requests. The origin had loaded the worklet before the measured interval.

A separate Node runner using the real WASM passed file and streaming ASR in Ukrainian, English, and mixed mode. The streams produced 12, 12, and 26 nonempty partial events and 10, 15, and 25 final words, with approximate RTFs of 0.75, 0.69, and 0.89, respectively. These tests exercise the engine API. Browser, microphone, and device verification remain separate.

## Failure cases and limits

Seven Node unit tests and two Python static-server tests passed. They covered WAV preflight and invalid sizes and timestamps, subtitle escaping, worklet flush and the exact 120-second limit, the PCM queue bound and explicit truncation, cancellation during the permission wait, and GET-only, Host, CSP, and Permissions-Policy handling.

The Chrome MCP safety flow checked an oversized WAV, cancellation before the worker finished, getUserMedia denial, and stopping a late track. The test substituted permission outcomes at the API boundary without interacting with the system consent dialog. The automated test tab showed no console errors or warnings after the final checks.

The narrow layout had no horizontal overflow in desktop Chrome. The screenshot viewport was 390 px and `innerWidth=433` at the profile's current zoom. Phone behavior and screen reader support were outside this layout check.

## Compatibility matrix

| Environment or scenario | Status |
| --- | --- |
| Desktop Chrome 158, Windows, FLEURS WAV | Passed with short samples |
| Desktop Chrome, live MediaStream from a test WAV | Interim transcript, final result, export, and stop passed |
| Physical microphone, noise suppression, and system permission prompt | Outside automated verification |
| Obscura 0.2.7 via stdio MCP | UI opens. ASR failed because the module worker did not start and DecompressionStream and Cache API were absent |
| Android Chrome, iPhone and iPad Safari, desktop Safari, Firefox, and Edge | Unverified |
| Recordings over 120 s, battery, heat, and memory pressure | Outside the first round. The audiobook mode was added later. Live and short WAV still have a 120-second limit. Battery and heat remain unverified |
| Natural switching within a sentence, accents, noise, and word alignment accuracy | Unverified |
| Offline startup and reload, PWA, WebGPU, and multithreaded builds | Unimplemented or unverified |
| Release and IP review, decoder licensing, and completeness of corresponding source | Open conditions in [LICENSING.md](LICENSING.md) |

Raw local evidence is in `.local/reports/chrome-benchmark.json`, `chrome-live-benchmark.json`, `chrome-safety.json`, `node-engine.json`, and `obscura-mcp-probe.json`. Command logs are in `.local/logs/`. Reports contain only public test fixtures and measurements from this task. Publication requires a fresh review of the specific source revision and artifacts.
