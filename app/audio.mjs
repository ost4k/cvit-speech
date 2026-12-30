import { inspectWav, LIMITS } from './core.mjs';

const attachmentTypes = new Set([
  'audio/ogg', 'audio/webm', 'audio/mp4', 'audio/wav', 'audio/mpeg', 'video/webm', 'video/mp4',
]);

// Decode with browser codecs. Keep the native buffer and downmix only the requested ASR window.
export async function decodeChatAttachment(blob, { signal, sampleRate, maxSamples }) {
  if (!attachmentTypes.has(blob.type.split(';')[0])) throw new Error('Unsupported attachment format.');
  const bytes = await blob.arrayBuffer();
  signal?.throwIfAborted();
  const context = new AudioContext({ sampleRate });
  let audio;
  try {
    if (context.sampleRate !== sampleRate) throw new Error('Browser does not support decoding at 16 kHz.');
    audio = await context.decodeAudioData(bytes);
  } finally {
    await context.close();
  }
  signal?.throwIfAborted();
  if (audio.length < 1 || audio.length > maxSamples || ![1, 2].includes(audio.numberOfChannels)) {
    throw new RangeError('Decoded audio exceeds the capture limits or uses an unsupported channel layout.');
  }
  const first = audio.getChannelData(0);
  const second = audio.numberOfChannels === 2 ? audio.getChannelData(1) : undefined;
  return {
    length: audio.length,
    read(start, end) {
      const pcm = first.slice(start, end);
      if (second) {
        for (let i = 0; i < pcm.length; i++) pcm[i] = (pcm[i] + second[start + i]) / 2;
      }
      return pcm;
    },
  };
}

export async function decodeLocalFile(file) {
  if (!file || file.size > LIMITS.fileBytes) throw new Error('Choose a WAV file up to 32 MiB.');
  const buffer = await file.arrayBuffer();
  const info = inspectWav(buffer); // Bound decoded PCM before invoking a native decoder.
  const context = new AudioContext({ sampleRate: LIMITS.sampleRate });
  let decoded;
  try {
    if (context.sampleRate !== LIMITS.sampleRate) throw new Error('This browser does not support decoding at 16 kHz.');
    decoded = await context.decodeAudioData(buffer);
  } finally {
    await context.close();
  }
  if (decoded.duration > LIMITS.durationSeconds + 0.01 || decoded.numberOfChannels !== info.channels) {
    throw new Error('The decoder returned an unexpected duration or channel count.');
  }
  const offline = new OfflineAudioContext(1, Math.ceil(decoded.duration * LIMITS.sampleRate), LIMITS.sampleRate);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start();
  const rendered = await offline.startRendering();
  return { pcm: rendered.getChannelData(0).slice(), duration: rendered.duration, source: info };
}
