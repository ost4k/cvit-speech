import { AdaptiveDecode, LIMITS, validateWords, segmentsFromWords, textFromWords } from './core.mjs';
import { MODEL, cachedAsset } from './model-manifest.mjs';
import { WASM } from './wasm-manifest.mjs';


let wasm, model, loadMetrics, busy = false, live;
let book;
const revision = MODEL.revision;
const CACHE = `slovocvit-speech-model-${revision}`;
const textDecoder = new TextDecoder();
postMessage({ type: 'ready' });

async function boundedBytes(response, maximum, progress) {
  if (!response.ok) throw new Error('Local model files are missing. Run prepare.py --models and build.py.');
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximum) throw new Error('The model exceeds its size limit.');
      progress?.(total);
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel();
    throw error;
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
  return result;
}

// Match the exact versioned cache keys once. Only missing assets contribute
// to download progress. Cache hits still go through the same digest check.
async function assetReader(id, mixed, cacheOnly = false) {
  let cache;
  try { cache = await caches.open(CACHE); } catch { /* Private browsing may disable caching. */ }
  const inputs = new Map();
  let total = 0, received = 0, last = -1;
  for (const [name, identity] of [['cvit-speech.wasm', WASM], ...Object.entries(MODEL.files)]) {
    if (name === 'tinylid.bin.gz' ? (!mixed || detector) : model) continue;
    const url = new URL('./assets/' + name, import.meta.url).href;
    const key = name.endsWith('.wasm') ? url + '?sha256=' + identity.sha256 : url;
    const cached = await cachedAsset(cache, key);
    // A helper may only consume verified, local assets. Eviction or private
    // browsing leaves recognition running in the already-loaded primary.
    if (!cached && cacheOnly) return null;
    if (!cached) total += identity.bytes;
    inputs.set(name, { url, key, cached, identity });
  }
  const report = bytes => {
    if (id === undefined || !total) return;
    const percent = Math.min(99, Math.floor(100 * (received + bytes) / total));
    if (percent > last) postMessage({ id, type: 'progress', phase: 'download', percent: last = percent });
  };
  report(0);
  return async name => {
    const { url, key, cached, identity } = inputs.get(name);
    inputs.delete(name);
    const asset = await checkedAsset(url, identity, cache, key, cached, report);
    if (!cached) received += identity.bytes;
    return asset;
  };
}

async function checkedAsset(url, expected, cache, cacheKey, cached, progress) {
  if (!expected || expected.bytes > 34 * 1024 * 1024) throw new Error('Invalid model manifest.');
  const bytes = await boundedBytes(cached ?? await fetch(url, { credentials: 'omit' }), expected.bytes, cached ? undefined : progress);
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
  if (bytes.byteLength !== expected.bytes || hash !== expected.sha256) {
    await cache?.delete(cacheKey);
    throw new Error('The model checksum does not match. Rebuild the demo.');
  }
  if (!cached && cache) {
    try { await cache.put(cacheKey, new Response(bytes)); } catch { /* Cache quota is optional; inference can proceed. */ }
  }
  return { bytes, cacheHit: Boolean(cached) };
}

async function ungzip(bytes, maximum) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return boundedBytes(new Response(stream), maximum);
}

function allocate(bytes) {
  const pointer = wasm.tinyasr_alloc(bytes.byteLength);
  if (!pointer) throw new Error('Not enough memory.');
  new Uint8Array(wasm.memory.buffer, pointer, bytes.byteLength).set(bytes);
  return pointer;
}

function stringAt(pointer) {
  if (!pointer) return '';
  const memory = new Uint8Array(wasm.memory.buffer);
  let end = pointer;
  while (end < memory.length && memory[end] !== 0) end++;
  return textDecoder.decode(memory.subarray(pointer, end));
}

async function load(id, readAsset) {
  if (model) return { ...loadMetrics, reusedInWorker: true };
  const start = performance.now();
  const assets = [];
  for (const name of ['cvit-speech.wasm', 'en-ru-uk.tzf.gz', 'silero_vad.onnx.gz']) {
    postMessage({ id, type: 'progress', phase: `Loading ${name}` });
    assets.push(await readAsset(name));
  }
  const acquired = performance.now();
  const { instance } = await WebAssembly.instantiate(assets[0].bytes, { env: { now: () => performance.now() / 1000 } });
  wasm = instance.exports;
  const modelBytes = await ungzip(assets[1].bytes, 64 * 1024 * 1024);
  const vadBytes = await ungzip(assets[2].bytes, 4 * 1024 * 1024);
  const m = allocate(modelBytes), v = allocate(vadBytes), error = wasm.tinyasr_alloc(512);
  try {
    model = wasm.tinyasr_load(m, modelBytes.length, v, vadBytes.length, error, 512);
    if (!model) throw new Error(stringAt(error) || 'Could not open the model.');
  } finally {
    wasm.tinyasr_dealloc(m, modelBytes.length);
    wasm.tinyasr_dealloc(v, vadBytes.length);
    wasm.tinyasr_dealloc(error, 512);
  }
  loadMetrics = {
    revision, acquisitionMs: acquired - start, initializationMs: performance.now() - acquired,
    apiVersion: wasm.tinyasr_version(), languages: Array.from({ length: wasm.tinyasr_lang_count(model) }, (_, i) => stringAt(wasm.tinyasr_lang(model, i))),
    totalMs: performance.now() - start, compressedBytes: assets.reduce((n, a) => n + a.bytes.length, 0),
    cacheHits: assets.filter(a => a.cacheHit).length, assetCount: assets.length,
    wasmLinearMemoryBytes: wasm.memory.buffer.byteLength, reusedInWorker: false,
  };
  return loadMetrics;
}

let detector;
async function loadDetector(readAsset) {
  if (detector) return;
  const read = readAsset ?? await assetReader(undefined, true);
  const asset = await read('tinylid.bin.gz');
  const bytes = await ungzip(asset.bytes, 8 * 1024 * 1024);
  const p = allocate(bytes);
  try {
    detector = wasm.tinylid_load(p, bytes.length);
    if (!detector) throw new Error('Cannot load the language detector.');
  } finally { wasm.tinyasr_dealloc(p, bytes.length); }
}

function transcribeMixed(id, pcm, beam) {
  const start = performance.now();
  const words = [];
  let detected;
  const a = allocate(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
  const langs = allocate(new TextEncoder().encode('uk,en\0'));
  const selected = wasm.tinyasr_alloc(16);
  try {
    for (let offset = 0; offset < pcm.length;) {
      const pointer = a + offset * 4;
      const length = wasm.cvit_language_span(pointer, pcm.length - offset);
      if (!length || wasm.tinylid_detect(detector, pointer, length, langs, selected, 16, 0) !== 1) {
        throw new Error('Could not identify the spoken language.');
      }
      detected = stringAt(selected);
      const part = transcribeSingle(id, pcm.subarray(offset, offset + length), detected, beam, offset, pcm.length);
      for (const word of part.words) {
        words.push({ ...word, start: word.start + offset / LIMITS.sampleRate, end: word.end + offset / LIMITS.sampleRate });
      }
      offset += length;
    }
  } finally {
    wasm.tinyasr_dealloc(a, pcm.byteLength);
    wasm.tinyasr_dealloc(langs, 6);
    wasm.tinyasr_dealloc(selected, 16);
  }
  return makeResult(words, pcm.length / LIMITS.sampleRate, 'uk,en', detected, performance.now() - start, wasm.memory.buffer.byteLength);
}

function transcribe(id, pcm, language, beam = 4) {
  if (![1, 2, 4].includes(beam)) throw new RangeError('Invalid decoder beam.');
  if (live) throw new Error('Finish dictation first.');
  if (!model) throw new Error('Load the model first.');
  if (!(pcm instanceof Float32Array) || !pcm.length || pcm.length > LIMITS.durationSeconds * LIMITS.sampleRate ||
      !['uk', 'en', 'uk,en'].includes(language) || pcm.some(s => !Number.isFinite(s))) throw new Error('Invalid audio or language.');
  return language === 'uk,en' ? transcribeMixed(id, pcm, beam) : transcribeSingle(id, pcm, language, beam);
}

function transcribeSingle(id, pcm, language, beam, offset = 0, total = pcm.length) {
  const start = performance.now();
  const audio = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const a = allocate(audio);
  const lang = new TextEncoder().encode(language + '\0');
  const l = allocate(lang);
  let file;
  const words = [];
  let peak = wasm.memory.buffer.byteLength;
  let detected;
  try {
    file = wasm.tinyasr_file_new(model, l, beam, 0, 0);
    if (!file) throw new Error('Could not create a transcription session.');
    wasm.tinyasr_file_push(file, a, pcm.length);
    wasm.tinyasr_file_finish(file);
    for (;;) {
      const pointer = wasm.tinyasr_file_next(file);
      peak = Math.max(peak, wasm.memory.buffer.byteLength);
      if (!pointer) break;
      words.push(...JSON.parse(stringAt(pointer)));
      if (id !== undefined) postMessage({ id, type: 'progress', phase: 'Transcribing',
        fraction: (offset + pcm.length * wasm.tinyasr_file_progress(file)) / total });
    }
    detected = stringAt(wasm.tinyasr_file_lang(file));
  } finally {
    if (file) wasm.tinyasr_file_free(file);
    wasm.tinyasr_dealloc(a, audio.byteLength);
    wasm.tinyasr_dealloc(l, lang.byteLength);
  }
  const elapsedMs = performance.now() - start;
  const durationSeconds = pcm.length / LIMITS.sampleRate;
  return makeResult(words, durationSeconds, language, detected, elapsedMs, peak);
}

function makeResult(words, durationSeconds, language, detected, elapsedMs, peak) {
  const validated = validateWords(words, durationSeconds);
  return {
    schemaVersion: 1, engine: 'tinyasr', revision, languageRequested: language, languageLast: detected,
    durationSeconds, text: textFromWords(validated), words: validated, segments: segmentsFromWords(validated),
    metrics: { inferenceMs: elapsedMs, realTimeFactor: durationSeconds ? elapsedMs / 1000 / durationSeconds : 0,
      wasmLinearMemoryPeakBytes: peak, modelLoad: loadMetrics, totalProcessMemoryBytes: null },
    qualification: 'Local demo; this run does not qualify other devices or human-speech accuracy.',
  };
}

function startPart(language, { liveBeam, lowCpu }) {
  if (!model || live || !['uk', 'en', 'uk,en'].includes(language)) throw new Error('The model is not ready for dictation.');
  const first = new TextEncoder().encode(language.split(',')[0] + '\0');
  const f = allocate(first);
  try {
    const session = wasm.tinyasr_session_new(model, f, wasm.tinyasr_clock(), liveBeam, Number(lowCpu), 0, 0);
    if (!session) throw new Error('Could not start dictation.');
    live = { session, language, liveBeam, lowCpu, chunks: language === 'uk,en' ? [] : null, words: [], samples: 0, inferenceMs: 0, peak: wasm.memory.buffer.byteLength, start: performance.now() };
  } finally {
    wasm.tinyasr_dealloc(f, first.length);
  }
  return { started: true, maxSeconds: LIMITS.durationSeconds };
}

function commitEvents(events) {
  for (const event of events) if (event.type === 'commit') live.words.push(...event.words);
}

function pushPart(pcm) {
  if (!live || !(pcm instanceof Float32Array) || !pcm.length || pcm.length > 4096 ||
      live.samples + pcm.length > LIMITS.durationSeconds * LIMITS.sampleRate || pcm.some(s => !Number.isFinite(s))) {
    throw new Error('The audio stream is invalid or too long.');
  }
  const start = performance.now();
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const pointer = allocate(bytes);
  let events;
  try { events = JSON.parse(stringAt(wasm.tinyasr_session_push(live.session, pointer, pcm.length))); }
  finally { wasm.tinyasr_dealloc(pointer, bytes.length); }
  live.inferenceMs += performance.now() - start;
  live.chunks?.push(pcm);
  live.samples += pcm.length;
  live.peak = Math.max(live.peak, wasm.memory.buffer.byteLength);
  commitEvents(events);
  return { events, durationSeconds: live.samples / LIMITS.sampleRate };
}

function finishPart() {
  if (!live) throw new Error('Dictation has not started.');
  try {
    const start = performance.now();
    const events = JSON.parse(stringAt(wasm.tinyasr_session_finish(live.session)));
    live.inferenceMs += performance.now() - start;
    live.peak = Math.max(live.peak, wasm.memory.buffer.byteLength);
    commitEvents(events);
    // API 10 previews one language. Resolve mixed speech at pauses before returning final words.
    if (live.chunks) {
      const pcm = new Float32Array(live.samples);
      let offset = 0;
      for (const chunk of live.chunks) { pcm.set(chunk, offset); offset += chunk.length; }
      const mixed = transcribeMixed(undefined, pcm, live.liveBeam);
      mixed.mode = 'live';
      mixed.metrics.inferenceMs += live.inferenceMs;
      mixed.metrics.realTimeFactor = mixed.metrics.inferenceMs / 1000 / mixed.durationSeconds;
      mixed.metrics.sessionWallMs = performance.now() - live.start;
      return mixed;
    }
    const result = makeResult(live.words, live.samples / LIMITS.sampleRate, live.language,
      stringAt(wasm.tinyasr_session_lang(live.session)), live.inferenceMs, live.peak);
    result.mode = 'live';
    result.metrics.sessionWallMs = performance.now() - live.start;
    return result;
  } finally { wasm.tinyasr_session_free(live.session); live = undefined; }
}

// Bound the working set even for mixed mode, which needs the original PCM
// for its final pass. Preserve one absolute timeline across engine sessions.
let recording;
function startLive(language, recognitionMode, requested) {
  // Segmented capture restarts the worker for each part.
  const maxSamples = requested === Infinity || requested === undefined
    ? LIMITS.liveSeconds * LIMITS.sampleRate : requested;
  if (!Number.isSafeInteger(maxSamples) || maxSamples < 1) throw new RangeError('Invalid live limit.');
  const profile = new AdaptiveDecode(recognitionMode);
  startPart(language, profile);
  recording = { language, profile, maxSamples, words: [], samples: 0, inferenceMs: 0, started: performance.now() };
  return { started: true, maxSeconds: maxSamples / LIMITS.sampleRate };
}
function commitPart() {
  const part = finishPart();
  const shift = recording.samples / LIMITS.sampleRate;
  const words = part.words.map(w => ({ ...w, start: w.start + shift, end: w.end + shift }));
  recording.words.push(...words);
  recording.samples += Math.round(part.durationSeconds * LIMITS.sampleRate);
  recording.inferenceMs += part.metrics.inferenceMs;
  recording.detected = part.languageLast;
  return words;
}
function pushLive(pcm, pendingSeconds) {
  if (!live || !(pcm instanceof Float32Array) || !pcm.length || pcm.length > 4096 ||
      recording.samples + live.samples + pcm.length > recording.maxSamples) {
    throw new Error('Invalid live audio or duration.');
  }
  let checkpoint;
  // TinyASR fixes the profile at session creation. Finish the current
  // sentence before switching, keeping the PCM queue and model intact.
  const profile = recording.profile;
  if (recording.switchAtBoundary || live.samples + pcm.length > LIMITS.durationSeconds * LIMITS.sampleRate) {
    commitPart();
    checkpoint = { words: recording.words, seconds: recording.samples / LIMITS.sampleRate };
    startPart(recording.language, profile);
  }
  const before = live.inferenceMs;
  const update = pushPart(pcm);
  // Evaluate each profile only after it has actually processed audio.
  if (profile.liveBeam === live.liveBeam && profile.lowCpu === live.lowCpu) {
    profile.observe(pcm.length / LIMITS.sampleRate, live.inferenceMs - before, pendingSeconds);
  }
  recording.switchAtBoundary = (recording.language === 'uk,en' && live.samples >= 8 * LIMITS.sampleRate
    || profile.liveBeam !== live.liveBeam || profile.lowCpu !== live.lowCpu)
    && update.events.some(event => event.type === 'commit');
  return { ...update, checkpoint, partSeconds: update.durationSeconds, durationSeconds: update.durationSeconds + recording.samples / LIMITS.sampleRate };
}
function finishLive() {
  try {
    commitPart();
    const result = makeResult(recording.words, recording.samples / LIMITS.sampleRate, recording.language,
      recording.detected, recording.inferenceMs, wasm.memory.buffer.byteLength);
    result.mode = 'live';
    result.metrics.sessionWallMs = performance.now() - recording.started;
    return result;
  } finally { recording = undefined; }
}

self.onmessage = async ({ data }) => {
  const { id, type } = data;
  if (type === 'book-pause') {
    if (!book) { postMessage({ id, type: 'error', message: 'No audiobook is being processed.' }); return; }
    book.paused = Boolean(data.paused);
    if (!book.paused) book.resume?.();
    postMessage({ id, type: 'result', result: { paused: book.paused } });
    return;
  }
  if (busy) { postMessage({ id, type: 'error', message: 'The recognizer is busy.' }); return; }
  busy = true;
  try {
    let result;
    if (model && data.language === 'uk,en' && ['transcribe', 'live-start', 'book'].includes(type)) await loadDetector();
    switch (type) {
      case 'load': {
        const mixed = data.language === 'uk,en';
        const readAsset = await assetReader(id, mixed, data.cacheOnly);
        if (!readAsset) {
          result = { cacheMiss: true };
          break;
        }
        result = await load(id, readAsset);
        if (mixed) await loadDetector(readAsset);
        postMessage({ id, type: 'progress', phase: 'ready', percent: 100 });
        break;
      }
      case 'transcribe': result = transcribe(id, data.pcm, data.language, data.beam); break;
      case 'live-start': result = startLive(data.language, data.recognitionMode, data.maxSamples); break;
      case 'live-push': result = pushLive(data.pcm, data.pendingSeconds); break;
      case 'live-finish': result = finishLive(); break;
      case 'book': {
        if (!model || live) throw new Error('The model is not ready for audiobook transcription.');
        const { bookRules, runAudiobook } = await import('./audiobook.mjs');
        book = { paused: false };
        try {
          result = await runAudiobook(data.file, {
            language: data.language,
            rules: bookRules(wasm),
            transcribe: (pcm, language) => transcribe(undefined, pcm, language),
            onInfo: info => postMessage({ id, type: 'progress', phase: 'Preparing audiobook', bookInfo: info }),
            onPiece: piece => postMessage({ id, type: 'progress', phase: 'Audiobook', fraction: piece.processedUntilSeconds / piece.durationSeconds, bookPiece: piece }),
            waitWhilePaused: async () => { if (book.paused) await new Promise(resolve => { book.resume = resolve; }); },
          });
        } finally { book = undefined; }
        break;
      }
    }
    if (!result) throw new Error('Unknown command.');
    postMessage({ id, type: 'result', result });
  } catch (error) {
    postMessage({ id, type: 'error', message: error.message });
  } finally { busy = false; }
};
