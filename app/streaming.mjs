import { Input, BlobSource, AudioBufferSink, MP4, WEBM, OGG, MP3, WAVE } from 'mediabunny';
import { createLocalSpeech as createBrowserSpeech } from './local-speech.mjs';

// Each request is independent so a seek never requires decoding the preceding audio.
export async function decodeStreamingAttachment(blob, { signal, sampleRate, maxSamples }) {
  signal?.throwIfAborted();
  let failure, closed = false;
  const input = new Input({
    source: new BlobSource(blob, {
      maxCacheSize: 4 * 1024 * 1024,
      handleUnhandledError(error) { failure = error; },
    }),
    formats: [MP4, WEBM, OGG, MP3, WAVE],
  });
  function close() {
    if (closed) return;
    closed = true;
    signal?.removeEventListener('abort', close);
    input.dispose();
  }
  function check() {
    signal?.throwIfAborted();
    if (failure) throw failure;
    if (closed) throw new Error('Streaming decoder is closed.');
  }
  signal?.addEventListener('abort', close, { once: true });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track || !(await track.canDecode())) throw new Error('No decodable audio track.');
    const origin = Math.max(0, await input.getFirstTimestamp());
    const length = Math.round((await input.computeDuration() - origin) * sampleRate);
    check();
    if (!Number.isSafeInteger(length) || length < 1 || length > maxSamples) {
      throw new RangeError('Invalid duration or recording exceeds the configured limit.');
    }
    const sink = new AudioBufferSink(track);
    return {
      length, close,
      async read(start, end) {
        check();
        const count = end - start;
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 ||
            end > length || count < 1 || count > 60 * sampleRate) {
          throw new RangeError('Invalid transcription window.');
        }
        const from = origin + start / sampleRate;
        const to = origin + end / sampleRate;
        // Preroll includes the packet straddling the left edge. Preserve gaps as silence.
        const context = new OfflineAudioContext(1, count, sampleRate);
        let scheduled = false;
        for await (const { buffer, timestamp } of sink.buffers(Math.max(0, from - 1), to)) {
          check();
          const offset = Math.max(0, from - timestamp);
          if (buffer.duration <= offset || timestamp >= to) continue;
          if (buffer.numberOfChannels > 2 || !Number.isFinite(timestamp)) {
            throw new Error('Unsupported audio layout or timestamp.');
          }
          const source = context.createBufferSource();
          source.buffer = buffer;
          source.connect(context.destination);
          source.start(Math.max(0, timestamp - from), offset);
          scheduled = true;
        }
        check();
        if (!scheduled) throw new Error('No decoded samples in the requested window.');
        const result = await context.startRendering();
        check();
        return result.getChannelData(0);
      },
    };
  } catch (error) {
    close();
    signal?.throwIfAborted();
    throw error;
  }
}

export function createLocalSpeech(options = {}) {
  return createBrowserSpeech({ decodeAttachment: decodeStreamingAttachment, ...options });
}
