export const LIMITS = Object.freeze({ fileBytes: 32 * 1024 * 1024, durationSeconds: 120, liveSeconds: 3600, sampleRate: 16000 });

// Start fresh for each operation. Model acquisition is excluded from timing.
export class AdaptiveDecode {
  #automatic;
  #level;
  #audio = 0;
  #cost = 0;
  #headroom = 0;
  constructor(mode = 'auto') {
    this.#automatic = mode === 'auto';
    this.#level = this.#automatic ? 0 : ['quality', 'balanced', 'fast'].indexOf(mode);
    if (this.#level < 0) throw new RangeError('Invalid recognition mode.');
  }
  get fileBeam() { return [4, 2, 1][this.#level]; }
  get liveBeam() { return this.#level === 2 ? 1 : 4; }
  get lowCpu() { return this.#level !== 0; }
  observe(audioSeconds, elapsedMs, pendingSeconds = 0) {
    if (!this.#automatic) return;
    this.#audio += audioSeconds;
    this.#cost += elapsedMs / 1000;
    // Streaming incurs brief CPU bursts at each partial decode. Average
    // those over a second unless half the steady-state queue is already full.
    if (this.#audio < 1 && pendingSeconds < 1) return;
    const ratio = this.#cost / this.#audio;
    if (ratio >= 0.9 || pendingSeconds >= 1) {
      this.#level = Math.min(2, this.#level + 1);
      this.#headroom = 0;
    } else if (ratio < 0.45 && pendingSeconds < 0.25) {
      this.#headroom += this.#audio;
      if (this.#headroom >= 12) {
        this.#level = Math.max(0, this.#level - 1);
        this.#headroom = 0;
      }
    } else this.#headroom = 0;
    this.#audio = this.#cost = 0;
  }
}

export function inspectWav(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 44 || buffer.byteLength > LIMITS.fileBytes) {
    throw new Error('Use a WAV file up to 32 MiB.');
  }
  const view = new DataView(buffer);
  const tag = (at) => String.fromCharCode(...new Uint8Array(buffer, at, 4));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE' || view.getUint32(4, true) + 8 !== buffer.byteLength) {
    throw new Error('Use a standard RIFF/WAVE file.');
  }
  let format, dataBytes;
  for (let offset = 12; offset + 8 <= buffer.byteLength;) {
    const size = view.getUint32(offset + 4, true);
    const end = offset + 8 + size;
    if (end > buffer.byteLength) throw new Error('The WAV file has an invalid chunk size.');
    if (tag(offset) === 'fmt ') {
      if (format || size < 16) throw new Error('The WAV file has an invalid format chunk.');
      format = {
        encoding: view.getUint16(offset + 8, true), channels: view.getUint16(offset + 10, true),
        rate: view.getUint32(offset + 12, true), byteRate: view.getUint32(offset + 16, true),
        align: view.getUint16(offset + 20, true), bits: view.getUint16(offset + 22, true),
      };
    } else if (tag(offset) === 'data') {
      if (dataBytes !== undefined) throw new Error('Multiple audio chunks are not supported.');
      dataBytes = size;
    }
    offset = end + (size % 2);
  }
  if (!format || !dataBytes) throw new Error('The WAV file contains no audio.');
  const { encoding, channels, rate, byteRate, align, bits } = format;
  if (![1, 2].includes(channels) || rate < 8000 || rate > 48000 ||
      !(encoding === 1 && [16, 24, 32].includes(bits) || encoding === 3 && bits === 32) ||
      align !== channels * bits / 8 || byteRate !== rate * align || dataBytes % align !== 0) {
    throw new Error('Use mono or stereo WAV at 8–48 kHz with 16-, 24-, or 32-bit PCM or float32 samples.');
  }
  const frames = dataBytes / align;
  const duration = frames / rate;
  if (!Number.isFinite(duration) || duration <= 0 || duration > LIMITS.durationSeconds) {
    throw new Error('The demo accepts audio up to 120 seconds long.');
  }
  return { channels, rate, frames, duration };
}

export function validateWords(words, duration) {
  let previous = 0;
  return words.map((word) => {
    if (typeof word.text !== 'string' || !word.text.trim() || !Number.isFinite(word.start) ||
        !Number.isFinite(word.end) || word.start < 0 || word.end < word.start ||
        word.start < previous || word.end > duration + 0.5) throw new Error('The model returned invalid timestamps.');
    previous = word.start;
    return { text: word.text, start: word.start, end: word.end, ...(word.join === true ? { join: true } : {}) };
  });
}

export function segmentsFromWords(words) {
  const segments = [];
  for (const word of words) {
    let last = segments.at(-1);
    if (!last || word.start - last.start >= 7 || /[.!?…]$/.test(last.text)) {
      last = { start: word.start, end: word.end, text: word.text.trim() };
      segments.push(last);
    } else {
      last.text += `${word.join ? '' : ' '}${word.text.trim()}`;
      last.end = word.end;
    }
  }
  return segments;
}

export function textFromWords(words) {
  return words.map((word, i) => `${i && !word.join ? ' ' : ''}${word.text.trim()}`).join('');
}

export function timestamp(seconds, separator = '.') {
  const ms = Math.max(0, Math.round(seconds * 1000));
  return `${String(Math.floor(ms / 3600000)).padStart(2, '0')}:${String(Math.floor(ms / 60000) % 60).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}${separator}${String(ms % 1000).padStart(3, '0')}`;
}

export function exportResult(result, format) {
  if (format === 'json') return JSON.stringify(result.mode === 'audiobook' ? { ...result, text: textFromWords(result.words) } : result, null, 2) + '\n';
  if (format === 'txt') {
    let chapter;
    const lines = result.mode === 'audiobook' && !result.complete ? [`Partial result through ${timestamp(result.processedUntilSeconds)}.`, ''] : [];
    for (const segment of result.segments) {
      if (segment.chapter && segment.chapter !== chapter) { lines.push('', segment.chapter); chapter = segment.chapter; }
      lines.push(`[${timestamp(segment.start)} – ${timestamp(segment.end)}] ${segment.text}`);
    }
    return lines.join('\n') + '\n';
  }
  if (!['srt', 'vtt'].includes(format)) throw new Error('Unknown export format');
  const separator = format === 'srt' ? ',' : '.';
  const cues = result.segments.map((s, i) => `${i + 1}\n${timestamp(s.start, separator)} --> ${timestamp(s.end, separator)}\n${s.text.replaceAll('-->', '→').replace(/[\r\n]+/g, ' ')}`).join('\n\n');
  return (format === 'vtt' ? 'WEBVTT\n\n' : '') + cues + '\n';
}
