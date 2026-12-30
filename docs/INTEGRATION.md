# Cvit Speech integration

## Streaming media

Install `npm install @cvit/speech mediabunny@^1.66.8`. Use a bundler or import map to resolve the optional Mediabunny peer. It is separate from the Reader build. Supply the [model files](https://github.com/ost4k/cvit-speech/blob/v0.2.0/docs/SDK.md) on your own origin.

```js
import { createLocalSpeech } from '@cvit/speech/streaming';

const speech = createLocalSpeech();
try {
  const result = await speech.transcribeAttachment(file, {
    language: 'uk,en',
    limits: { maxBytes: 800_000_000, maxDurationSeconds: 6 * 3600 },
    onProgress: ({ percent }) => console.log(percent),
  });
  console.log(result.text);
} finally {
  speech.dispose();
}
```

The streaming adapter reads a Blob through a 4 MiB source cache and renders up to 60 seconds of mono PCM per window. MP4, WebM, Ogg, MP3 and WAV require a decodable primary audio track with one or two channels. Browser codec support varies. A failed stream is never retried as a whole-file decode. Pass an AbortSignal as `signal` to cancel. Metadata, text and timestamps still grow with the recording. Choose application limits appropriate for your devices.

## Chat and dictation in the browser

Build with `python tools/build.py --reader-only`. The archive in
`.local/artifacts/cvit-speech-reader.zip` contains the Apache-2.0 TinyASR worker,
worklet, models, notices and an ES module entry point. It omits the demo,
audiobook decoder and npm dependencies. Keep relative paths intact when serving
`local-speech.mjs`. The worker checks each asset against its SHA-256 manifest.
Mixed native recognition requires tinylid.bin next to the ASR weights.

One instance accepts one operation at a time. A successful operation keeps
the worker warm for 60 seconds by default. Use `dispose()` on retirement.
`modelStatus(language)`, `downloadModel(language, { reinstall })`, and
`removeModel()` manage this revision of the device cache. The optional
`onProgress` callback reports `phase: 'download'` and `percent` only for bytes
missing from the device cache. The `ready` event also fires after verifying
cached assets. Keep download progress separate from recognition progress.

```js
import { createLocalSpeech } from '@cvit/speech/browser';

const speech = createLocalSpeech({ recognitionMode: 'auto' });
const transcript = await speech.transcribeAttachment(mediaBlob, {
  language,
  signal,
  limits: { maxBytes: admittedBytes, maxDurationSeconds: admittedSeconds },
  expectedDurationSeconds: validatedMediaDurationSeconds,
  getPlaybackTime: () => player.currentTime,
  onProgress: ({ percent, words }) => renderCaptions(percent, words),
});

const preview = await speech.startLive({
  stream: recorderStream,
  audioContext,
  language,
  signal,
  maxDurationSeconds: admittedSeconds,
  onPartial: ({ text }) => renderPreview(text),
  onLimit,
  onError,
});
const final = await preview.stop();
```

### Editor dictation

Live updates retain `text` and expose `committedText`, `partialText`,
`committedWords`, `partialWords` and the incremental `newCommittedWords`.
Insert only new confirmed words, respecting `join`. Keep partials out of
the document. Mixed speech remains provisional until language resolution.
After `await session.stop()` append the final result beyond the committed
prefix once. Cancellation discards unconfirmed input.

For continuous editor capture, supply `onSegment(result)` instead of
`maxDurationSeconds`. The microphone stays open across recognition windows.
Append the uncommitted suffix of each completed segment once and reset
your preview prefix. Updates and timestamps refer to the current segment.
`stop()` returns only the last segment. Audio awaiting the worker is bounded
to 30 seconds. Handle `onLimit` for persistent overload or device loss.

### Adaptive recognition

Each auto job starts with beam 4. The worker measures processing time relative to audio duration and pending PCM. It steps down at 90% of real time or a one-second backlog, and steps up after at least 12 seconds of headroom below 45% with less than 250 ms pending. Live sessions switch at commit or chunk boundaries. Uninterrupted speech can still overflow the queue before a safe boundary. In that case recover from the complete recording. Manual `quality`, `balanced` and `fast` profiles use live beam 4, 4 and 1 respectively. The last two enable low CPU mode. File beams are 4, 2 and 1.

### Parallel attachment recognition

The default is one worker. On desktops with spare memory and CPU, pass
`attachmentWorkers` (1 through 4) to `createLocalSpeech` to
bound the total number of simultaneous recognition windows. An individual
`transcribeAttachment` call may override this setting with `attachmentWorkers`
(for example, to limit short recordings to a single worker). Each additional
worker allocates its own WASM memory and models. The first window runs alone
so that captions appear before extra workers start. Helpers verify the same
cached assets and never download them. If assets are missing, the primary
continues alone. A checksum or inference error fails the operation.
Decoder reads stay serial, a seek affects the next unscheduled window,
and partial results can arrive out of order. Progress counts each covered
sample once. Helpers terminate on completion, cancellation, or failure.
Live dictation uses one worker regardless of this setting.

Pass `adaptiveWorkers: true` to `transcribeAttachment` to treat the worker
count as a ceiling. Only interactive recordings over 120 seconds use trials.
The initial short window and silent batches do not set the baseline. The
scheduler sums recent covered audio seconds per processing second across
workers, including decode time. It tries one more cached worker when at
least 24 seconds per proposed worker remain unscheduled. It rolls back
gains below 10% or two consecutive drops below 80% of the reference speed,
then waits two measurement rounds before retrying. A round requires a
speech batch of at least 20 seconds from every worker. These thresholds
are heuristics. Worker startup is excluded from the estimate.

Instead of `true`, `adaptiveWorkers` can take an object. `minGain` sets the
fractional gain required per added worker (default 0.1). `minSpeed` sets a
minimum audio-seconds per wall-second before growth. `underPressure()`
suppresses growth and retires helpers at idle boundaries. `preferred` delays
probing above a previous result for two rounds. `onConfirmed(count)` reports
the last validated size after processing the windows. Persist it only if the
attachment operation succeeds.

### Attachment progress and timing

The per-operation callback reports cumulative sorted words, duration in seconds and integer coverage from 0 through 100. Overlap is counted once. Progress measures audio coverage, without estimating time remaining. Intermediate words can contain gaps after a seek. Use absolute timestamps, discard provisional output on cancellation and share only a complete result. The constructor's progress callback separately reports model acquisition.

With either interactive option, the first window covers up to 12 seconds. A seek prioritizes an unprocessed window on the next iteration. On recordings longer than two minutes, sequential windows combine up to three ranges (28 seconds including context), reusing the preceding four seconds of decoded PCM. File adaptation measures decoding and inference against newly covered audio, excluding model startup. For long recordings inject `decodeAttachment(blob, { signal, sampleRate, maxSamples })` returning `{ length, read(start, end), close() }`. The asynchronous reader uses mono sample offsets at 16 kHz with an exclusive end. Return null only when whole-file decoding is safe.

- For a live preview, pass the same `MediaStream` as the recorder and the allowed recording duration. The library uses the audio track and keeps the recorder tracks active when transcription ends. The audio context passed with the stream must run at 16 kHz and remains owned by the recorder. `stop()` finishes processing captured audio. `cancel()` and `AbortSignal` stop transcription.
- For the final transcript of a chat recording, pass the complete `Blob` to `transcribeAttachment`. This includes the start if the engine was still loading and the tail after a live queue overflow. The same path handles a locally decrypted attachment. Pass the validated media duration in seconds and cancel if the message becomes unavailable. The result has `complete: true` only after all windows are processed successfully.
- The standard limits for a voice message are 30,000,000 bytes and 3,600 seconds. Override either value with limits.maxBytes or limits.maxDurationSeconds. Byte and sample counts must be positive safe integers. Recognition processes the full recording in windows of up to 60 seconds with 4 seconds of overlap, returning absolute timestamps. Exceeding a limit, a material duration mismatch, or an incomplete window returns an error.
- The built-in decoder uses Web Audio for Ogg/Opus, WebM/Opus, MP4/AAC, WAV, and MP3 when the browser supports the codec and container. It decodes the whole file into a buffer, so validate memory use on target devices before allowing longer recordings. If the browser cannot decode a format, provide a local `decodeAttachment`. It returns 16 kHz mono PCM as a `Float32Array` or an object with a sample count in `length` and a `read(start, end)` method for sequential window reads.
- To start dictation, call `startLive` after a user action without providing a `stream`. The library opens the microphone. In this mode the session closes any supplied `audioContext` when it ends. Live capture defaults to 3,600 seconds. Set maxDurationSeconds for a different limit. For continuous dictation pass onSegment without maxDurationSeconds. Append each finalized segment and append the last result from stop() once. Segment timestamps are local to that segment. The continuous queue holds up to 30 seconds. The worker finalizes parts of up to 120 seconds on a shared timeline. The cold-start queue holds up to 30 seconds of PCM. `onLimit` also reports queue overflow. If the queue overflows, stop the session and mark the final result as partial.

An optional injected `createEngine()` returns a new local instance per operation. For attachments, it implements `transcribe(pcm, language)` and `cancel()`. For live mode, it also implements `startLive(language, { maxSamples })`, `pushLive(pcm)`, and `finishLive()`. An engine may expose its own limit in `maxSeconds`. Starting live transcription returns an error if the engine's limit is below the requested duration.

`pushLive` returns `durationSeconds` and `commit` events with a `words` array or `partial` events with `open` and `tail` arrays. `finishLive` returns `words` and a `metrics` object. Each word has `text`, `start`, `end`, and an optional `join`. Timestamps are in seconds. `cancel()` must release resources and interrupt the current request.

Before enabling the feature in chat, verify a compatible local engine, formats, and devices, including Android Chrome and iOS Safari. The API returns results in memory. The application controls whether to store or send text.

## Server-side audiobook processing

The native command accepts a local file and returns final JSON on stdout. It requires FFmpeg, FFprobe, and the native engine built with `python tools/build_native.py`. After building, run `speech-executor transcribe` with the arguments below. The local executable has an `.exe` extension on Windows.

```text
speech-executor transcribe --audio <local-file> --scratch-dir <private-directory> --language uk --workers 1
```

The compatibility command `python tools/transcribe_audiobook.py` accepts the same arguments and forwards them to the native command.

The command supports WAV and Ogg with an audio track, with defaults of 512 MiB and 3 hours. Override these on the transcribe command with `--max-bytes` and `--max-seconds`. The HTTP demo retains its own limits. `--workers` sets the maximum parallel workers per book, from 1 to 8. The command reads decoded audio through an FFmpeg pipe and keeps a bounded number of PCM windows in memory. The compatibility argument `--scratch-dir` must point to an existing directory. On error, the command exits with a nonzero status and writes a message to stderr.

The result includes `schemaVersion`, `complete`, `language`, `durationSeconds`, `sourceSha256`, `modelRevision`, and `words` with absolute timestamps. The background job must verify the source audio hash before accepting the result. Matching timestamps to chapter text is a separate stage. Application deployments need a process supervisor that limits CPU, RAM, disk, and run time and terminates the decoder child process on forced cancellation. The local demo's progress mode prepares a working SQLite queue in a private directory.

Client-side audiobook processing is an additional local demo scenario. Distribution requires the same review of client engine licensing and browser compatibility.
