import { AdaptiveDecode, LIMITS } from './core.mjs';
import { SpeechClient } from './speech-client.mjs';
import { MODEL, cachedAsset } from './model-manifest.mjs';

const cacheName = 'slovocvit-speech-model-' + MODEL.revision;
const supported = new Set(['uk', 'en', 'uk,en']);

// Compare equal-size batches after every lane has reported at least once.
// In-flight work from the previous pool size must not bias a new trial.
export class AttachmentPool {
  constructor(limit, policy = {}) {
    this.policy = policy;
    this.confirmed = undefined;
    this.hold = 2;
    this.limit = limit;
    this.size = 1;
    this.epoch = 0;
    this.samples = new Map();
    this.cooldown = 0;
  }
  observe(worker, epoch, seconds, ms) {
    if (epoch !== this.epoch || seconds < 20 || ms <= 0 || this.retire) return;
    this.samples.set(worker, seconds * 1000 / ms);
  }
  decide(remainingSeconds) {
    if (this.retire) return 0;
    // Respond to UI stalls even when a silent lane has no speed sample.
    if (this.policy.underPressure?.()) {
      this.samples.clear();
      this.cooldown = 2;
      this.retire = this.size > 1;
      return this.retire ? -1 : 0;
    }
    if (this.samples.size < this.size) return 0;
    const speed = [...this.samples.values()].reduce((sum, rate) => sum + rate, 0);
    this.samples.clear();
    const trial = this.baseline !== undefined;
    const slow = this.size > 1 && this.speed && speed < this.speed * 0.8;
    this.slowRounds = slow ? this.slowRounds + 1 : 0;
    if (this.size > 1 && ((trial && speed < this.baseline * (1 + (this.policy.minGain ?? 0.1))) || this.slowRounds >= 2)) {
      this.retire = true;
      return -1;
    }
    if (trial) this.confirmed = this.size;
    this.baseline = undefined;
    if (!slow) this.speed = speed;
    if (this.cooldown) { this.cooldown--; return 0; }
    if (slow || this.size >= this.limit || remainingSeconds < 24 * (this.size + 1)) return 0;
    if (speed < (this.policy.minSpeed ?? 0)) return 0;
    // A remembered ceiling delays a new probe, never bypasses a fresh trial.
    if (this.size >= this.policy.preferred && this.hold > 0) { this.hold--; return 0; }
    this.baseline = speed;
    return 1;
  }
  resize(delta) {
    this.epoch++;
    this.size += delta;
    this.samples.clear();
    this.speed = undefined;
    this.slowRounds = 0;
    this.retire = false;
    if (delta < 0) {
      this.confirmed = Math.min(this.confirmed ?? 1, this.size);
      this.baseline = undefined;
      this.cooldown = 2;
    }
  }
}

export function browserRuntime({ onProgress = () => {}, recognitionMode = 'auto', idleMs = 60000 } = {}) {
  if (!Number.isFinite(idleMs) || idleMs < 0 || idleMs > 3600000) throw new RangeError('Invalid idle timeout.');
  let client, timer, token;
  const helpers = new Set();
  function stopHelpers() {
    for (const helper of helpers) helper.cancel();
    helpers.clear();
  }
  function dispose() {
    stopHelpers();
    clearTimeout(timer);
    token = undefined;
    client?.cancel();
    client = undefined;
  }
  function acquire() {
    if (token) throw new Error('Speech engine is busy.');
    clearTimeout(timer);
    const profile = new AdaptiveDecode(recognitionMode);
    const current = token = Symbol();
    const worker = client ??= new SpeechClient(onProgress);
    let ready;
    function load(language = 'uk') {
      if (!supported.has(language)) throw new RangeError('Invalid speech language.');
      return ready ??= worker.load(language);
    }
    function transcriber(client, profile) {
      return async (pcm, language = 'uk', onFraction,
        { coveredSeconds = pcm.length / LIMITS.sampleRate, decodeMs = 0 } = {}) => {
        await load(language);
        if (current !== token) throw new DOMException('Canceled', 'AbortError');
        const started = performance.now();
        const result = await client.transcribe(pcm, language, profile.fileBeam, onFraction);
        // Count only newly covered audio, including the cost of decoding
        // and context overlap. Exclude acquisition of a cold model.
        const elapsedMs = decodeMs + performance.now() - started;
        if (result.words.length || elapsedMs >= 900 * coveredSeconds) profile.observe(coveredSeconds, elapsedMs);
        return result;
      };
    }
    return {
      load,
      transcribe: transcriber(worker, profile),
      async extraWorkers(language = 'uk', count) {
        if (current !== token) throw new DOMException('Canceled', 'AbortError');
        const workers = await Promise.all(Array.from({ length: count }, async () => {
          const helper = new SpeechClient();
          helpers.add(helper);
          const { cacheMiss } = await helper.load(language, true);
          if (current !== token) throw new DOMException('Canceled', 'AbortError');
          if (cacheMiss) {
            helper.cancel();
            helpers.delete(helper);
            return null;
          }
          return {
            transcribe: transcriber(helper, new AdaptiveDecode(recognitionMode)),
            retire() { if (helpers.delete(helper)) helper.cancel(); },
          };
        }));
        return workers.filter(Boolean);
      },
      async startLive(language = 'uk', { maxSamples } = {}) {
        await load(language);
        if (current !== token) throw new DOMException('Canceled', 'AbortError');
        return worker.startLive(language, { recognitionMode, maxSamples });
      },
      pushLive(pcm, pendingSeconds) {
        if (current !== token) throw new DOMException('Canceled', 'AbortError');
        return worker.pushLive(pcm, pendingSeconds);
      },
      finishLive() {
        if (current !== token) throw new DOMException('Canceled', 'AbortError');
        return worker.finishLive();
      },
      cancel() { if (current === token) dispose(); },
      release() {
        if (current !== token) return;
        stopHelpers();
        token = undefined;
        timer = setTimeout(dispose, idleMs);
      },
    };
  }
  async function modelStatus(language = 'uk') {
    if (!supported.has(language)) throw new RangeError('Invalid speech language.');
    if (!globalThis.caches || !await caches.has(cacheName)) return { state: 'missing', bytes: 0 };
    const cache = await caches.open(cacheName);
    const { WASM } = await import('./wasm-manifest.mjs');
    let bytes = 0, missing = false, damaged = false;
    for (const [name, expected] of Object.entries({ ...MODEL.files, 'cvit-speech.wasm': WASM })) {
      const url = new URL('./assets/' + name, import.meta.url);
      if (name.endsWith('.wasm')) url.searchParams.set('sha256', expected.sha256);
      const response = await cachedAsset(cache, url.href);
      if (!response) {
        if (name !== 'tinylid.bin.gz' || language === 'uk,en') missing = true;
        continue;
      }
      const data = await response.arrayBuffer();
      bytes += data.byteLength;
      const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))]
        .map(b => b.toString(16).padStart(2, '0')).join('');
      damaged ||= data.byteLength !== expected.bytes || hash !== expected.sha256;
    }
    return { bytes, state: damaged ? 'damaged' : missing ? 'missing' : 'ready' };
  }
  async function removeModel() {
    if (token) throw new Error('Speech engine is busy.');
    dispose();
    if (globalThis.caches) await caches.delete(cacheName);
  }
  async function downloadModel(language = 'uk', { reinstall = false } = {}) {
    if (reinstall) await removeModel();
    const engine = acquire();
    try {
      await engine.load(language);
      const status = await modelStatus(language);
      if (status.state !== 'ready') throw new Error('The model could not be cached.');
      engine.release();
      return status;
    } catch (error) { engine.cancel(); throw error; }
  }
  return { acquire, dispose, modelStatus, removeModel, downloadModel };
}
