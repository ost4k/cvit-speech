Cvit Speech runs Ukrainian and English speech recognition locally in the browser. It supports live dictation, bilingual speech and timed captions.

### What's included

- Continuous microphone dictation with confirmed words and revisable previews.
- Timed transcription, progress, cancellation and playback-aware scheduling.
- Adaptive recognition with up to four workers for long recordings.
- Rust sources, a WebAssembly SDK and a minimal microphone example.

### Install

Download **cvit-speech-0.1.0-browser.zip** or install the tarball directly from this release.

```sh
npm install https://github.com/ost4k/cvit-speech/releases/download/v0.1.0/cvit-speech-0.1.0.tgz
```

Import `createLocalSpeech` from `@cvit/speech/browser`. Serve the SDK directory over HTTPS or localhost with its workers, worklet and assets together.

**Model weights are separate.** From the [v0.1.0 source](https://github.com/ost4k/cvit-speech/tree/v0.1.0), run `python tools/prepare.py --models` and copy the three verified files from `.local/assets/` into the SDK's `assets/` directory. Open `dictation.html` to try the microphone demo.

[Integration guide](https://github.com/ost4k/cvit-speech/blob/v0.1.0/docs/INTEGRATION.md) · [Test coverage and limitations](https://github.com/ost4k/cvit-speech/blob/v0.1.0/docs/QUALIFICATION.md) · [Licensing](https://github.com/ost4k/cvit-speech/blob/v0.1.0/docs/LICENSING.md)

SHA256SUMS covers the three attached distribution files.