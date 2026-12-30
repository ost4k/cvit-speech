# Cvit Speech

Local Ukrainian and English speech recognition for the browser. Includes the WebAssembly engine, worker, microphone worklet and a dictation example.

```sh
npm install @cvit/speech
```

Serve the package directory intact on HTTPS or localhost. The three model weights are separate. From the [matching source tag](https://github.com/ost4k/cvit-speech/tree/v0.2.0), run `python tools/prepare.py --models` and copy the three verified compressed model files into the served `assets/` directory beside the WASM file. Preserve the compressed bytes. Open `dictation.html` to try the microphone.

```js
import { createLocalSpeech } from '@cvit/speech/browser';

const speech = createLocalSpeech();
const result = await speech.transcribeAttachment(file, { language: 'uk' });
console.log(result.text);
speech.dispose();
```

For long recordings install `mediabunny@^1.66.8` separately and import `createLocalSpeech` from `@cvit/speech/streaming` instead. Use a bundler or an import map resolving mediabunny. Keep worker URLs relative to the served modules. See [integration](https://github.com/ost4k/cvit-speech/blob/v0.2.0/docs/INTEGRATION.md) for configurable limits, supported codecs, progress, cancellation and continuous dictation.

Apache-2.0. See LICENSE and THIRD_PARTY_NOTICES.md. The optional Mediabunny peer uses MPL-2.0 and is not bundled.
