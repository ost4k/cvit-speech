import { LIMITS, segmentsFromWords, textFromWords, validateWords } from './core.mjs';
import { LiveDictation } from './live-dictation.mjs';
import { decodeChatAttachment } from './audio.mjs';

import { AttachmentPool, browserRuntime } from './browser-runtime.mjs';

const voiceLimits = { maxBytes: 30_000_000, maxDurationSeconds: LIMITS.liveSeconds };
const overlapSamples = 4 * LIMITS.sampleRate;

// Ownership splits at the midpoint of an overlap, independently of playback
// order. A seek can reprioritize any unprocessed window without moving words.
function planWindows(length, interactive) {
  const size = (interactive ? 12 : 60) * LIMITS.sampleRate;
  const windows = [];
  for (let start = 0; start < length; start += size - overlapSamples) {
    const end = Math.min(length, start + size);
    windows.push({
      start, end,
      lower: start ? start + overlapSamples / 2 : 0,
      upper: end === length ? length : end - overlapSamples / 2,
    });
    if (end === length) break;
  }
  return windows;
}

function sampleLimit(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds * LIMITS.sampleRate > Number.MAX_SAFE_INTEGER) {
    throw new RangeError('Expected a recording limit representable as a positive safe sample count.');
  }
  const samples = Math.floor(seconds * LIMITS.sampleRate);
  if (!samples) throw new RangeError('The recording limit is shorter than one sample.');
  return samples;
}

async function recognizeWindows(audio, engine, { language, signal, getPlaybackTime, onProgress, attachmentWorkers, adaptiveWorkers }) {
  const rate = LIMITS.sampleRate;
  const durationSeconds = audio.length / rate;
  const interactive = Boolean(getPlaybackTime || onProgress);
  const windows = planWindows(audio.length, interactive);
  const batch = interactive && durationSeconds > 120;
  const pool = adaptiveWorkers && batch && attachmentWorkers > 1 && engine.extraWorkers
    ? new AttachmentPool(attachmentWorkers, adaptiveWorkers) : null;
  let previousEnd, tail;
  const pending = [...windows];
  const active = new Map();
  let completed = 0, percent = -1, stopped = false;
  let words = [];
  function report(changed = false) {
    if (!onProgress || stopped || signal?.aborted) return;
    let samples = completed;
    for (const partial of active.values()) samples += partial;
    const next = Math.min(99, Math.floor(100 * samples / audio.length));
    if (changed || next > percent) {
      percent = Math.max(next, percent);
      onProgress({ durationSeconds, percent, words });
    }
  }
  async function readNext() {
    signal?.throwIfAborted();
    const time = getPlaybackTime?.();
    const cursor = Number.isFinite(time) ? Math.min(audio.length - 1, time * rate) : 0;
    const index = pending.findIndex(part => part.upper > cursor);
    const slot = index < 0 ? 0 : index;
    const [part] = pending.splice(slot, 1);
    // Keep the first result and each new seek responsive. During sequential
    // playback combine adjacent ownership ranges to avoid repeated inference.
    const contiguous = batch && previousEnd === part.start + overlapSamples;
    if (contiguous) {
      for (let n = 1; n < 3 && pending[slot]?.lower === part.upper; n++) {
        const [next] = pending.splice(slot, 1);
        part.upper = next.upper;
        part.end = next.end;
        next.words = [];
      }
    }
    const { start, end } = part;
    const readStart = contiguous && tail ? previousEnd : start;
    const beforeRead = performance.now();
    const fresh = audio instanceof Float32Array ? audio.slice(readStart, end) : await audio.read(readStart, end);
    signal?.throwIfAborted();
    if (!(fresh instanceof Float32Array) || fresh.length !== end - readStart) {
      throw new Error('Decoder did not return the entire requested window.');
    }
    let pcm = fresh;
    if (readStart !== start) {
      pcm = new Float32Array(end - start);
      pcm.set(tail);
      pcm.set(fresh, tail.length);
    }
    // Only retain the short context before the worker takes ownership of PCM.
    if (batch && !(audio instanceof Float32Array)) tail = pcm.slice(-overlapSamples);
    previousEnd = end;
    const decodeMs = performance.now() - beforeRead;
    return { part, pcm, decodeMs };
  }

  async function infer(worker, { part, pcm, decodeMs }) {
    const { start, end, lower, upper } = part;
    const epoch = pool?.epoch, started = performance.now();
    active.set(part, 0);
    const result = await worker.transcribe(pcm, language, ratio => {
      if (Number.isFinite(ratio) && ratio >= 0 && ratio <= 1 && active.has(part)) {
        const reached = start + ratio * (end - start);
        active.set(part, Math.max(0, Math.min(upper, reached) - lower));
        report();
      }
    }, { coveredSeconds: (upper - lower) / rate, decodeMs });
    active.delete(part);
    signal?.throwIfAborted();
    if (stopped) return;
    if (result.complete === false) throw new Error('The engine did not process the entire audio window.');
    part.words = [];
    for (const word of validateWords(result.words, (end - start) / rate)) {
      const wordStart = word.start + start / rate;
      if (wordStart >= lower / rate && wordStart < upper / rate) {
        part.words.push({ ...word, start: wordStart, end: word.end + start / rate });
      }
    }
    if (part.words.length) pool?.observe(worker, epoch, (upper - lower) / rate, decodeMs + performance.now() - started);
    completed += upper - lower;
    if (onProgress && completed < audio.length) {
      words = windows.flatMap(window => window.words ?? []);
      report(true);
    }
  }

  // Publish the first window before initializing any helper. Keep the
  // decoder single-owner and at most one transferred PCM buffer per worker.
  report();
  try {
    await infer(engine, await readNext());
    signal?.throwIfAborted();
    const available = [engine];
    const extra = Math.min(attachmentWorkers - 1, pending.length - 1);
    if (!adaptiveWorkers && extra > 0 && engine.extraWorkers) available.push(...await engine.extraWorkers(language, extra));
    const running = new Set();
    let failure;
    while (pending.length || running.size) {
      signal?.throwIfAborted();
      if (failure) throw failure;
      if (pool && pending.length && available.length) {
        const remaining = pending.reduce((total, part) => total + part.upper - part.lower, 0) / rate;
        if (pool.decide(remaining) > 0) {
          const [helper] = await engine.extraWorkers(language, 1);
          signal?.throwIfAborted();
          if (failure) throw failure;
          if (helper) {
            available.push(helper);
            pool.resize(1);
          } else pool.limit = pool.size;
        }
        // Never interrupt an in-flight window or retire the primary worker.
        if (pool.retire) {
          const idle = available.findIndex(worker => worker !== engine);
          if (idle >= 0) {
            available.splice(idle, 1)[0].retire?.();
            pool.resize(-1);
          }
        }
      }
      if (!pending.length || !available.length) {
        await Promise.race(running);
        continue;
      }
      const job = await readNext();
      if (failure) throw failure;
      const worker = available.shift();
      // A different lane can fail during an asynchronous read. Observe that
      // rejection immediately, then let the read finish before closing it.
      const task = infer(worker, job).then(
        () => available.push(worker),
        error => { failure ??= error; stopped = true; },
      ).finally(() => running.delete(task));
      running.add(task);
    }
    if (failure) throw failure;
  } finally { stopped = true; }
  if (pool?.confirmed) pool.policy.onConfirmed?.(pool.confirmed);
  words = windows.flatMap(window => window.words);
  return { complete: true, durationSeconds, text: textFromWords(words), words, segments: segmentsFromWords(words) };
}

export function createLocalSpeech({ createEngine, decodeAttachment = decodeChatAttachment, attachmentWorkers = 1, ...options } = {}) {
  if (![1, 2, 3, 4].includes(attachmentWorkers)) throw new RangeError('Expected one to four attachment workers.');
  const { acquire, ...controls } = browserRuntime(options);
  createEngine ??= acquire;
  return {
    ...controls,
    async transcribeAttachment(blob, { language, signal, limits = voiceLimits, expectedDurationSeconds,
      getPlaybackTime, onProgress, attachmentWorkers: workers = attachmentWorkers, adaptiveWorkers = false } = {}) {
      signal?.throwIfAborted();
      if (![1, 2, 3, 4].includes(workers)) throw new RangeError('Expected one to four attachment workers.');
      const maxSamples = sampleLimit(limits.maxDurationSeconds ?? voiceLimits.maxDurationSeconds);
      const maxBytes = limits.maxBytes ?? voiceLimits.maxBytes;
      if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 ||
          !(blob instanceof Blob) || blob.size === 0 || blob.size > maxBytes) {
        throw new RangeError('Attachment exceeds the configured byte limit.');
      }
      const decodeOptions = { signal, sampleRate: LIMITS.sampleRate, maxSamples, expectedDurationSeconds };
      let audio = await decodeAttachment(blob, decodeOptions);
      // A range decoder can explicitly opt into native decoding for small,
      // unsupported inputs. Never retry failed or malformed decodes implicitly.
      if (audio === null) {
        signal?.throwIfAborted();
        audio = await decodeChatAttachment(blob, decodeOptions);
      }
      let engine, result;
      let cancelled = false;
      const abort = () => {
        if (!engine || cancelled) return;
        cancelled = true;
        engine.cancel();
      };
      try {
        signal?.throwIfAborted();
        if (!Number.isSafeInteger(audio?.length) || audio.length < 1 || audio.length > maxSamples ||
            !(audio instanceof Float32Array) && typeof audio.read !== 'function') {
          throw new RangeError('Decoded audio exceeds the configured duration or has an invalid format.');
        }
        const durationSeconds = audio.length / LIMITS.sampleRate;
        if (expectedDurationSeconds !== undefined && (!Number.isFinite(expectedDurationSeconds) ||
            expectedDurationSeconds <= 0 || Math.abs(expectedDurationSeconds - durationSeconds) > 0.5)) {
          throw new RangeError('Decoded duration does not match the attachment duration.');
        }
        engine = createEngine();
        signal?.addEventListener('abort', abort, { once: true });
        result = await recognizeWindows(audio, engine, { language, signal, getPlaybackTime, onProgress, attachmentWorkers: workers, adaptiveWorkers });
        signal?.throwIfAborted();
        engine.release?.();
      } finally {
        signal?.removeEventListener('abort', abort);
        try { abort(); } finally { await audio?.close?.(); }
      }
      signal?.throwIfAborted();
      onProgress?.({ percent: 100, words: result.words, durationSeconds: result.durationSeconds });
      return result;
    },

    async startLive({ stream, audioContext, language, signal, maxDurationSeconds, onSegment,
      onPartial = () => {}, onLimit = () => {}, onError = () => {} } = {}) {
      signal?.throwIfAborted();
      if (onSegment !== undefined && (typeof onSegment !== 'function' || maxDurationSeconds !== undefined)) {
        throw new TypeError('Segmented dictation requires a callback and no duration cap.');
      }
      const maxSamples = onSegment ? Infinity : sampleLimit(maxDurationSeconds === undefined ? LIMITS.liveSeconds : maxDurationSeconds);
      const engine = createEngine();
      const dictation = new LiveDictation(engine, { stream, audioContext, maxSamples, onPartial, onLimit, onError, onSegment });
      let closed = false;
      let result;
      const cancel = () => {
        if (closed) return;
        closed = true;
        signal?.removeEventListener('abort', cancel);
        try { dictation.cancel(); } finally { engine.cancel(); }
      };
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        signal?.throwIfAborted();
        await dictation.start(language);
        signal?.throwIfAborted();
        return {
          stop() {
            if (result) return result;
            if (closed) return Promise.reject(new DOMException('Speech session cancelled.', 'AbortError'));
            result = dictation.stop().then(output => {
              if (closed) throw new DOMException('Speech session cancelled.', 'AbortError');
              engine.release?.();
              return output;
            }).finally(cancel);
            return result;
          },
          cancel,
        };
      } catch (error) {
        cancel();
        throw error;
      }
    },
  };
}
