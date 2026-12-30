export class SpeechClient {
  #worker;
  #pending = new Map();
  #sequence = 0;
  #handshakeTimer;
  constructor(onProgress = () => {}) { this.onProgress = onProgress; }

  #request(type, payload = {}, transfer = [], onFraction) {
    if (!this.#worker) {
      this.#worker = new Worker(new URL('./speech-worker.mjs', import.meta.url), { type: 'module' });
      this.#handshakeTimer = setTimeout(() => this.cancel('The browser did not start the module Web Worker within 10 seconds. Try a compatible browser.'), 10000);
      this.#worker.onmessage = ({ data }) => {
        if (data.type === 'ready') { clearTimeout(this.#handshakeTimer); return; }
        if (data.type === 'progress') {
          const request = this.#pending.get(data.id);
          if (request) {
            try {
              if (Number.isFinite(data.fraction)) request.onFraction?.(data.fraction);
              this.onProgress(data);
            } catch (error) { this.cancel(error.message); }
          }
          return;
        }
        const request = this.#pending.get(data.id);
        if (!request) return;
        this.#pending.delete(data.id);
        if (data.type === 'error') request.reject(new Error(data.message));
        else request.resolve(data.result);
      };
      this.#worker.onerror = () => this.cancel('Web Worker error. Try loading the model again.');
    }
    const id = ++this.#sequence;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject, onFraction });
      this.#worker.postMessage({ id, type, ...payload }, transfer);
    });
  }

  load(language, cacheOnly = false) { return this.#request('load', { language, cacheOnly }); }
  transcribe(pcm, language, beam = 4, onFraction) {
    return this.#request('transcribe', { pcm, language, beam }, [pcm.buffer], onFraction);
  }
  transcribeBook(file, language) { return this.#request('book', { file, language }); }
  pauseBook(paused) { return this.#request('book-pause', { paused }); }
  startLive(language, { recognitionMode, maxSamples } = {}) { return this.#request('live-start', { language, recognitionMode, maxSamples }); }
  pushLive(pcm, pendingSeconds) { return this.#request('live-push', { pcm, pendingSeconds }, [pcm.buffer]); }
  finishLive() { return this.#request('live-finish'); }
  cancel(message = 'Canceled. The model was unloaded from memory.') {
    clearTimeout(this.#handshakeTimer);
    if (this.#worker) {
      this.#worker.onmessage = null;
      this.#worker.onerror = null;
      this.#worker.terminate();
    }
    this.#worker = undefined;
    for (const request of this.#pending.values()) request.reject(new DOMException(message, 'AbortError'));
    this.#pending.clear();
  }
}
