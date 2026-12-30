Cvit Speech 0.2.0 brings local Ukrainian and English recognition to npm.

```sh
npm install @cvit/speech
```

- Use `@cvit/speech/browser` for microphone dictation and short attachments.
- For longer recordings install `mediabunny@^1.66.8` separately and use `@cvit/speech/streaming`. The decoder reads seekable windows for WAV, Ogg, MP3, MP4 and WebM when the browser supports the audio track.
- Set attachment byte and duration limits per request. Use `onSegment` for continuous dictation.
- Configure the native transcribe command with `--max-bytes` and `--max-seconds`.

Model weights are separate. From the v0.2.0 source run `python tools/prepare.py --models`, then copy the three verified compressed model files into the SDK assets directory. Serve the SDK over HTTPS or localhost with the original directory layout.

[Setup](https://github.com/ost4k/cvit-speech/blob/v0.2.0/docs/SDK.md) ? [Integration](https://github.com/ost4k/cvit-speech/blob/v0.2.0/docs/INTEGRATION.md) ? [Licensing](https://github.com/ost4k/cvit-speech/blob/v0.2.0/docs/LICENSING.md)

SHA256SUMS covers the three distribution files.