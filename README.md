# Cvit Speech 0.2.0

Cvit Speech is licensed under [Apache-2.0](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for dependencies and data.

A Cvit tool from Slovocvit. Helping software bloom.

This local speech recognition library transcribes local WAV files, large Ogg Opus audiobooks, and microphone dictation in Ukrainian or English. Mixed mode uses TinyLID at sustained pauses or after 30 seconds. Live mixed previews use Ukrainian until the final bilingual pass. Short language switches may be missed. It requires neither an account nor a recognition server.

The browser SDK supports local dictation and timed captions for audio and video. The native executor supports long recordings. The demo servers are for local development. The [licensing review](docs/LICENSING.md) tracks open issues. The [integration guide](docs/INTEGRATION.md) covers the client API and the audiobook server command. The [public audiobook sample test](docs/AUDIOBOOKS.md) records results and verification limits. The opt-in [server queue experiment](docs/QUEUE-LAB.md) tests native workers, multithreading, and browser assistance. The standard browser demo processes audio locally.

## Browser SDK

Install the browser library from npm. For longer media, install the optional streaming decoder as well.

```sh
npm install @cvit/speech
npm install mediabunny@^1.66.8
```

Import `createLocalSpeech` from `@cvit/speech/browser` for short recordings or `@cvit/speech/streaming` for windowed decoding. The latter reads only the requested ranges using Mediabunny and browser codecs. The default attachment limits are 30 MB and one hour. Applications can override both. Continuous dictation with `onSegment` has no fixed total duration. See [SDK setup](docs/SDK.md) and [integration](docs/INTEGRATION.md).

The SDK excludes weights. From a checkout of the matching tag run
`python tools/prepare.py --models` and copy the three verified model files
from `.local/assets/` into the SDK's `assets/` folder. Host the complete
directory on your own HTTPS origin. For npm installations use the directory
`node_modules/@cvit/speech/` as the source of the SDK files. Preserve the compressed bytes under `assets/`. Import `createLocalSpeech` from `./local-speech.mjs`. The browser package runs without npm or the optional audiobook decoder.

To build the combined package from source, use Python 3.11+, Rust 1.91.1 with the WASM target and standard library notices, and the locked Cargo dependencies.

```sh
cargo fetch --locked
python tools/prepare.py --models
python tools/build.py --reader-only
```

See [integration](docs/INTEGRATION.md) for progress, cancellation and the decoder API. [Release packaging](docs/RELEASE.md) describes the local artifacts and verification steps.

## Minimal microphone example

Extract the combined local build, or place the matching model files under
`assets/` in the extracted browser SDK. For the combined build, copy both
files from [examples/dictation](examples/dictation) next to `local-speech.mjs`.
Serve this directory over HTTPS or localhost and open `dictation.html`.
Choose a language, select **Start**, grant microphone permission and wait
for **Listening**. The dimmed words can change. Select **Stop** to finish
processing and replace the preview with the final transcript.

The standalone SDK archive includes this example. Model files are separate.
See [qualification](docs/QUALIFICATION.md) for known browser and device limits.

## Optional browser demo

You need Python 3.11+, Node and npm to install the locked Opus decoder, Rust 1.91.1 with the `wasm32-unknown-unknown` target, and a current browser. Run these commands from the repository root.

```powershell
rustup target add wasm32-unknown-unknown
cargo fetch --locked
python tools/prepare.py --models
npm ci --prefix examples/audiobook --ignore-scripts
python tools/build.py
python tools/serve.py
```

Open **http://127.0.0.1:18765/**. The server binds to loopback only. Avoid running a generic `python -m http.server` from the repository root. No new environment variables are required.

`prepare.py --models` downloads about 39.2 MB of compressed weights from a pinned upstream commit. It verifies each file against the exact size and Git blob identity in `upstream.lock.json`. The browser retrieves the weights from the local server during model preparation (35.3 MB), with another 3.88 MB on first mixed use. It verifies SHA-256 even for cached files. To verify downloaded files offline, run:

```powershell
python tools/prepare.py --verify --models
```

The build stages static files in `.local/artifacts/demo/` and checks the self-contained Opus bundle against the SHA-256 in `decoder.lock.json`. npm is needed during setup. The browser runs without npm, a CDN, or private packages. The weights are stored in `.local/assets/`.

The complete TinyASR source and build script are in `vendor/tinyasr/`. `build.py` compiles the browser engine from those sources and adds a checksum to the build. Use `prepare.py --reference-wasm` to retrieve the historical upstream binary separately. See the [architecture](docs/ARCHITECTURE.md), [examples](examples/README.md), and [contribution guide](CONTRIBUTING.md).

## Files and dictation

1. Choose **File** or **Live dictation**, then select the recognition language.
2. For file transcription, choose a WAV, Ogg Opus file, or sample recording and select **Transcribe**. The browser prepares the model automatically and processes Ogg Opus in parts.
3. For microphone input, select **Start dictation**. The first run also prepares the model.
4. Allow microphone access for this origin and wait for **Microphone active**. The demo refines the interim transcript after you stop.
5. Download TXT, JSON, SRT, or WebVTT after file transcription or after selecting **Stop dictation**.

The short WAV demo accepts up to 120 seconds. This is a demo input limit. WAV support covers RIFF, 16-, 24-, and 32-bit PCM or float32, mono or stereo, 8–48 kHz, and files up to 32 MiB. This WAV input does not accept MP3, video or RF64. For MP3 and video use the attachment SDK. The demo validates WAV before native decoding. The browser converts it to mono at 16 kHz.

The microphone path runs from a 16 kHz AudioContext through an AudioWorklet and a Web Worker to a TinyASR session. It neither plays the audio through speakers nor records it to a file. The JavaScript queue holds at most two seconds of PCM, including the request in progress. Overload stops dictation and marks the result as truncated. **Cancel** stops the audio tracks and the worker. **Stop dictation** processes the audio already received and finalizes the transcript. After cancellation, the next run prepares the model from cache again.

## Local server demo

To compare browser and server recognition in the same interface, install the native engine, FFmpeg, and FFprobe. The first `cargo fetch` downloads the registry dependencies pinned in `Cargo.lock`. The build can then run offline.

```powershell
cargo fetch --locked
python tools/build_native.py
python tools/build.py
python tools/serve_lab.py
```

Open **http://127.0.0.1:18767/**. **In the browser** is the default. Selecting **On the server** sends the file to this loopback origin. Dictation runs in the browser.

The demo server accepts WAV and Ogg Opus up to 512 MiB and 3 hours, one recording at a time. During processing, the interface shows the duration, completed chunks, and worker assignments. Economy uses one worker. Automatic uses up to four. Maximum adds workers as chunks finish, up to eight within the current CPU budget, estimated available memory, and number of chunks. Higher-load modes become available when resources allow. Mode selection does not benchmark speed.

The server stores temporary files and PCM in `.local/tmp/speech-lab/` outside the web root. Rust prepares windows, runs recognition, maintains the SQLite queue, and sends progress events to the demo's local HTTP interface. It deletes temporary files after normal completion or an error. Server processing continues when the tab closes. The current result is available until another run begins or the process stops. This mode is local and single-user.

## Ogg Opus audiobooks

Choose a large `.opus` or `.ogg` file to enter audiobook mode automatically. This mode has no overall 120-second or 32 MiB limit. It currently supports one complete mono or stereo Ogg Opus stream. MP3, Vorbis, chained Ogg, and large WAV files are currently unsupported in this mode.

The demo reads audio with `File.slice()` in 4 KiB chunks. It reads up to 64 KiB at the start and 128 KiB at the end separately for metadata. A separate classic worker with the pinned `ogg-opus-decoder` returns 16 kHz PCM. The ASR worker downmixes stereo and processes 60-second windows with 4 seconds of overlap. The PCM window buffer uses 3.66 MiB. The decoder, ASR copy, and WASM use additional memory. The transcript grows with the length of the book. The demo avoids buffering the full compressed file or the full decoded audio.

Container limits still apply. At most 1 MiB of consecutive input may produce no PCM, and one decoder call may return at most 32 seconds of PCM. These limits apply to metadata and individual blocks. Unusually dense DTX or metadata streams may require additional processing by Ogg page.

A TXT chapter list such as `00:00 - 33:54 – Chapter 1` is optional. It accepts `MM:SS`, `HH:MM:SS`, and several dash types. Overlapping or invalid ranges are rejected. The TXT provides chapter boundaries for export. Forced alignment against the full book is outside this feature. JSON preserves chapters and segment markers. TXT adds chapter titles.

**Pause audiobook** takes effect after the current ASR call. Resuming keeps the same decoder and position. You can export completed windows during processing. Partial JSON includes `complete: false` and `processedUntilSeconds`. Partial TXT includes a header identifying it as partial. **Cancel** stops the worker and keeps the completed portion available for export. Automatic recovery after closing the tab is unavailable. Overlap boundaries can affect words and timestamps, so review them in editing. Full-book character accuracy has not been established.

To process private books from the CLI, pass explicit file paths.

```powershell
node tools/benchmark_audiobook.mjs --audio 'C:/path/book.opus' --chapters 'C:/path/chapters.txt'
```

JSON, TXT, SRT, and VTT outputs go to `.local/reports/private/` outside Git. The CLI updates the intermediate JSON every 10 windows and prints only numeric progress and metrics to stdout. A checkpoint contains the source file's SHA-256. To resume from the same source, pass `--resume .local/reports/private/audiobook-result.json` and the same `--audio` and `--chapters` arguments. The CLI verifies the hash before ASR, replays decoding to restore Opus state, and skips completed ASR except for two boundary windows. A closed browser tab cannot resume automatically.

Use `node tools/verify_audiobook_result.mjs` to verify existing local exports. The Node runner uses the same audiobook coordinator with the real decoder and ASR. A full Node run does not cover the browser or system file picker.

Mixed mode chooses a language per chunk. Switching languages within a sentence remains unverified. A few short recordings cannot establish overall model accuracy or suitability for audiobooks.

## Privacy and measurements

The HTTP server `tools/serve.py` serves static files and rejects POST. This mode uses no upload or ASR API, telemetry, Web Speech API, external fonts, CDN, or fallback server ASR. CSP limits requests to this origin. The browser blocks camera and location access. Microphone access is limited to this origin after a user action.

The browser downloads demo samples from the local server. It does not send user audio, filenames, or transcripts back. The cache contains only verified model files. Results stay in tab memory until clearing, reload, or explicit export. The server does not log URLs or contents.

JSON reports ASR time, RTF, allocated WASM memory, WAV preparation time, and UI timer delay. Live mode also reports time to first text and peak PCM queue size. WASM memory is the linear buffer size after calls. It does not shrink when the engine frees internal objects. Total browser RAM remains `null`. Model loading times are for localhost.

## Verification

```powershell
python tools/build_native.py --test
node --test tests/core.test.mjs tests/live.test.mjs tests/audiobook.test.mjs
node tests/node-engine.mjs
python -m unittest discover -s tests -p "test_*.py"
python tools/obscura_probe.py --binary "C:/path/to/obscura.exe"
```

Build both the browser and native versions first. The Node engine test runs WASM built from source for Ukrainian, English, and mixed files and streams. Its PCM resampler does not exercise browser decoding. Separate tests cover WAV limits, the queue, trailing worklet audio, and cancellation.

For Chrome DevTools MCP, use a dedicated tab on this origin and the scripts `tests/chrome-qualification.js`, `chrome-live-setup.js`, and `chrome-live-finish.js`. The live setup replaces only the getUserMedia boundary with a real MediaStream from a public WAV file. After setup, use MCP to click **Start dictation** in the browser, then run the finish script. It restores the API and releases the tracks. Use a tab without an active dictation session.

The audiobook flow uses `tests/chrome-book-setup.js`, `chrome-book-pause.js`, `chrome-book-finish.js`, and `chrome-book-cancel.js` in a dedicated tab at `?test=book` with a public 180-second Ogg Opus sample. Keep private books outside the web root.

Obscura 0.2.7 was checked through its stdio MCP. It opens the page but does not start the module worker and lacks DecompressionStream and the Cache API. ASR did not pass. No new browser or profile was installed. See the [qualification matrix](docs/QUALIFICATION.md) for the results and limits.

On the original test machine, the platform's `tools/run_logged.py` stored command logs in this repository's `.local/logs/`. Generated reports are in `.local/reports/`. The external runner is optional on other machines.

## Sample sources

Two short Google FLEURS recordings come from validation row 0 for `uk_ua` and `en_us`. See the [dataset](https://huggingface.co/datasets/google/fleurs) (CC BY 4.0). Credit goes to Google FLEURS / FLoRes-101 contributors, Conneau et al. (2022).

The viewer's float32 WAV was converted to PCM16. The mixed sample joins both recordings with one second of silence. Identifiers, transcripts, changes, and SHA-256 hashes are in `tests/fixtures/human-manifest.json`. To fetch them again, run `python tools/fetch_fixtures.py`.

The synthetic eSpeak NG 1.52.0 fixtures are kept separately for diagnosis. They did not pass the speech smoke test and are excluded from accuracy evidence.

## Credits & Attribution

If you use this library in your product, we'd appreciate a mention in your open-source credits, documentation, or acknowledgements. Attribution beyond the licence requirements is appreciated, but not required.

[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists third-party notices. Builds include the notice texts in the artifact's `licenses/` directory.

## Low-level browser client

`SpeechClient` provides `load`, `transcribe`, `startLive`, `pushLive`, `finishLive`, and `cancel`. PCM is mono at 16 kHz in a Float32Array. Time is measured in seconds.

JSON `schemaVersion: 1` includes words, segments, the requested and last-chunk languages, the model revision, and metrics. `languageLast` identifies only the final chunk. Partial events carry interim text. Only one session can be active at a time. Sending PCM through `SpeechClient` detaches the supplied ArrayBuffer in the caller.
