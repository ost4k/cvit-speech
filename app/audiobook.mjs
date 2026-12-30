import { segmentsFromWords } from './core.mjs';

export const BOOK = Object.freeze({ readBytes: 4096, sampleRate: 16000 });

export function bookRules(wasm) {
  const windowSeconds = wasm.cvit_book_window_seconds();
  const capacity = windowSeconds * BOOK.sampleRate;
  return {
    windowSeconds,
    overlapSeconds: wasm.cvit_book_overlap_seconds(),
    openWindow() {
      const handle = wasm.cvit_book_new();
      const pointer = wasm.cvit_book_pcm(handle);
      return {
        capacity,
        get length() { return wasm.cvit_book_filled(handle); },
        get start() { return wasm.cvit_book_start(handle); },
        get pcm() { return new Float32Array(wasm.memory.buffer, pointer, capacity); },
        upper: final => wasm.cvit_book_upper(handle, final),
        owns: (final, start) => wasm.cvit_book_owns_word(handle, final, start),
        wrote(count) {
          if (!wasm.cvit_book_wrote(handle, count)) throw new Error('PCM window size exceeded.');
        },
        advance() {
          if (!wasm.cvit_book_advance(handle)) throw new Error('Incomplete PCM window.');
        },
        free: () => wasm.cvit_book_free(handle),
      };
    },
  };
}

export function parseChapters(text) {
  const time = value => {
    const parts = value.split(':').map(Number);
    if (parts.length < 2 || parts.length > 3 || parts.slice(1).some(n => n > 59)) throw new Error('Invalid timestamp in the TXT file.');
    const seconds = parts.reduce((total, n) => total * 60 + n, 0);
    if (!Number.isFinite(seconds)) throw new Error('Invalid timestamp in the TXT file.');
    return seconds;
  };
  const chapters = [];
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const match = line.match(/^\s*(\d+(?::\d{2}){1,2})\s*[-–—]\s*(\d+(?::\d{2}){1,2})\s*[-–—]\s*(.+?)\s*$/u);
    if (!match) {
      if (/^\s*\d+:/.test(line)) throw new Error('Could not read a chapter line in the TXT file.');
      continue;
    }
    const chapter = { start: time(match[1]), end: time(match[2]), title: match[3] };
    if (chapter.end <= chapter.start || chapters.length && chapter.start < chapters.at(-1).end) throw new Error('Chapter ranges overlap or are out of order.');
    chapters.push(chapter);
  }
  if (!chapters.length) throw new Error('The TXT file contains no chapters in the format “00:00 - 33:54 - Chapter 1”.');
  return chapters;
}

export async function inspectOpus(file) {
  const prefix = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
  const view = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength);
  const matches = (data, at, value) => [...value].every((c, i) => data[at + i] === c.charCodeAt(0));
  if (prefix.length < 47 || !matches(prefix, 0, 'OggS') || prefix[4] !== 0 || !(prefix[5] & 2)) throw new Error('Audiobook mode currently supports Ogg Opus (.opus or .ogg).');
  const header = 27 + prefix[26];
  if (!matches(prefix, header, 'OpusHead') || ![1, 2].includes(prefix[header + 9])) throw new Error('Use a mono or stereo Ogg Opus file.');
  const preSkip = view.getUint16(header + 10, true);
  const serial = view.getUint32(14, true);
  const tail = new Uint8Array(await file.slice(Math.max(0, file.size - 131072)).arrayBuffer());
  const tailView = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let duration;
  for (let at = 0; at + 27 <= tail.length; at++) {
    if (!matches(tail, at, 'OggS') || tail[at + 4] !== 0 || !(tail[at + 5] & 4)) continue;
    const count = tail[at + 26];
    if (at + 27 + count > tail.length) continue;
    let payload = 0;
    for (let i = 0; i < count; i++) payload += tail[at + 27 + i];
    if (at + 27 + count + payload !== tail.length) continue;
    if (tailView.getUint32(at + 14, true) !== serial) throw new Error('Chained Ogg streams are not supported yet.');
    const granule = tailView.getBigUint64(at + 6, true);
    if (granule > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Invalid Ogg duration.');
    duration = (Number(granule) - preSkip) / 48000;
  }
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('Could not find a valid Ogg Opus ending. The file may be incomplete.');
  return { durationSeconds: duration, channels: prefix[header + 9], encodedBytes: file.size };
}

export class OpusDecoderClient {
  #worker;
  #pending;
  constructor() {
    this.#worker = new Worker(new URL('./opus-worker.js', import.meta.url));
    this.#worker.onmessage = ({ data }) => {
      const pending = this.#pending;
      this.#pending = undefined;
      if (data.error) pending?.reject(new Error(data.error));
      else pending?.resolve(data.result);
    };
    this.#worker.onerror = () => { this.#pending?.reject(new Error('Could not start the local Opus decoder.')); this.free(); };
  }
  #call(type, bytes) {
    if (this.#pending) throw new Error('The Opus decoder is busy.');
    return new Promise((resolve, reject) => {
      this.#pending = { resolve, reject };
      this.#worker.postMessage({ type, bytes }, bytes ? [bytes.buffer] : []);
    });
  }
  get ready() { return this.#call('init'); }
  decode(bytes) { return this.#call('decode', bytes); }
  flush() { return this.#call('flush'); }
  free() { this.#worker?.terminate(); this.#worker = undefined; this.#pending = undefined; }
}

// Sequential decode → bounded window → awaited ASR: no queue grows with recording length.
// Split overlap ownership by word START time at the midpoint. Midpoint-of-word ownership
// can admit an earlier-starting alternative from the next window and reorder timestamps.
// ASR/timing accuracy at seams remains approximate.
export async function runAudiobook(file, { language, rules, transcribe, onPiece, onInfo = () => {}, waitWhilePaused = async () => {}, createDecoder = () => new OpusDecoderClient(), resumeAtPart = 0 }) {
  const info = await inspectOpus(file);
  if (!Number.isSafeInteger(resumeAtPart) || resumeAtPart < 0 || resumeAtPart > Math.ceil(info.durationSeconds / (rules.windowSeconds - rules.overlapSeconds))) throw new Error('Invalid resume position.');
  onInfo(info);
  const window = rules.openWindow();
  const windowBytes = window.capacity * Float32Array.BYTES_PER_ELEMENT;
  let decoder;
  let decodedSamples = 0, parts = 0, bytesRead = 0, bytesWithoutAudio = 0;
  let inferenceMs = 0, decodeMs = 0, peakWasm = 0, peakDecodePcmBytes = 0, modelLoad;
  const wallStart = performance.now();

  async function recognize(final) {
    if (!window.length) return;
    await waitWhilePaused();
    const start = window.start;
    const upper = window.upper(final);
    if (parts < resumeAtPart && !final) {
      parts++;
      window.advance();
      return;
    }
    const result = await transcribe(window.pcm.slice(0, window.length), language);
    inferenceMs += result.metrics.inferenceMs;
    peakWasm = Math.max(peakWasm, result.metrics.wasmLinearMemoryPeakBytes);
    modelLoad = result.metrics.modelLoad;
    const words = result.words.filter(w => window.owns(final, w.start))
      .map(w => ({ ...w, start: w.start + start, end: w.end + start }));
    parts++;
    await onPiece({ index: parts, words, segments: segmentsFromWords(words), processedUntilSeconds: upper, durationSeconds: info.durationSeconds,
      metrics: { inferenceMs, decodeMs, wasmLinearMemoryPeakBytes: peakWasm, pcmWindowBytes: windowBytes,
        decoderOutputPeakBytes: peakDecodePcmBytes, inputReadBytes: BOOK.readBytes, modelLoad } });
    if (!final) window.advance();
  }

  async function consume(decoded) {
    const { channelData, samplesDecoded, sampleRate, errors } = decoded;
    if (errors?.length) throw new Error('The decoder found corrupt Opus packets. You can export the completed portion.');
    if (!samplesDecoded) return;
    if (sampleRate !== BOOK.sampleRate || channelData.length !== info.channels || samplesDecoded > 32 * BOOK.sampleRate ||
        channelData.some(channel => channel.length !== samplesDecoded)) throw new Error('Unexpected size or format for the decoded block.');
    peakDecodePcmBytes = Math.max(peakDecodePcmBytes, channelData.reduce((sum, c) => sum + c.byteLength, 0));
    bytesWithoutAudio = 0;
    for (let at = 0; at < samplesDecoded;) {
      const filled = window.length;
      const pcm = window.pcm;
      const take = Math.min(window.capacity - filled, samplesDecoded - at);
      for (let i = 0; i < take; i++) {
        let sum = 0;
        for (const channel of channelData) sum += channel[at + i];
        const value = sum / channelData.length;
        if (!Number.isFinite(value)) throw new Error('Unexpected PCM values.');
        pcm[filled + i] = value;
      }
      window.wrote(take);
      decodedSamples += take;
      at += take;
      if (window.length === window.capacity) await recognize(false);
    }
  }

  try {
    decoder = createDecoder();
    await decoder.ready;
    for (let offset = 0; offset < file.size; offset += BOOK.readBytes) {
      await waitWhilePaused();
      const bytes = new Uint8Array(await file.slice(offset, offset + BOOK.readBytes).arrayBuffer());
      bytesRead += bytes.length;
      bytesWithoutAudio += bytes.length;
      const start = performance.now();
      const decoded = await decoder.decode(bytes);
      decodeMs += performance.now() - start;
      await consume(decoded);
      if (bytesWithoutAudio > 1024 * 1024) throw new Error('More than 1 MiB of container data produced no audio. Check the file.');
    }
    const start = performance.now();
    const remaining = await decoder.flush();
    decodeMs += performance.now() - start;
    await consume(remaining);
    const duration = decodedSamples / BOOK.sampleRate;
    if (Math.abs(duration - info.durationSeconds) > .05) throw new Error('The decoded audio duration does not match the container. You can export the completed portion.');
    await recognize(true);
    return { mode: 'audiobook', complete: true, durationSeconds: duration, processedUntilSeconds: duration, parts, resumeAtPart,
      metrics: { inferenceMs, decodeMs, endToEndMs: performance.now() - wallStart, realTimeFactor: inferenceMs / 1000 / duration,
        wasmLinearMemoryPeakBytes: peakWasm, pcmWindowBytes: windowBytes, decoderOutputPeakBytes: peakDecodePcmBytes,
        inputReadBytes: BOOK.readBytes, encodedBytesRead: bytesRead, modelLoad, totalProcessMemoryBytes: null } };
  } finally {
    try { await decoder?.free(); }
    finally { window.free(); }
  }
}

export function appendBookPiece(result, piece, chapters = []) {
  if (piece.index !== (result?.parts ?? 0) + 1) throw new Error('Audiobook parts are out of order.');
  const previous = result?.words.at(-1);
  if (previous && piece.words[0]?.start < previous.start) throw new Error('Timestamps are out of order at the boundary between parts.');
  const next = result ?? { schemaVersion: 1, mode: 'audiobook', complete: false, words: [], segments: [], chapters };
  next.words.push(...piece.words);
  next.segments.push(...piece.segments.map(s => ({ ...s, chapter: chapters.find(c => s.start >= c.start && s.start < c.end)?.title ?? null })));
  next.parts = piece.index;
  next.durationSeconds = piece.durationSeconds;
  next.processedUntilSeconds = piece.processedUntilSeconds;
  next.metrics = { ...piece.metrics, realTimeFactor: piece.metrics.inferenceMs / 1000 / piece.processedUntilSeconds, totalProcessMemoryBytes: null };
  return next;
}
