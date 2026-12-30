import { LocalMicrophone } from './microphone.mjs';
import { LIMITS, textFromWords } from './core.mjs';

// Two seconds of steady-state PCM, with a bounded cold-start backlog.
export class LiveDictation {
  #queue = [];
  #segmentSamples = 0;
  #rotate = false;
  #language;
  #loading = false;
  #catchingUp = false;
  #pendingSamples = 0;
  #draining;
  #finishing;
  #accepting = true;
  #cancelled = false;
  #words = [];
  #stable = [];
  #mixed = false;
  #partial = [];
  #failure;
  #started;
  #firstTextMs;
  #peakPendingSamples = 0;
  #truncated = false;
  #captureLimitReached = false;
  constructor(client, { onPartial, onLimit, onError, audioContext, stream, maxSamples, onSegment }) {
    this.onSegment = onSegment;
    this.client = client;
    this.onPartial = onPartial;
    this.onLimit = onLimit;
    this.onError = onError;
    this.maxSamples = maxSamples;
    this.microphone = new LocalMicrophone(pcm => this.#enqueue(pcm), (message, reason) => {
      if (reason === 'duration') this.#captureLimitReached = true;
      onLimit(message);
    }, onError, audioContext, stream, maxSamples);
  }
  async start(language) {
    this.#mixed = language === 'uk,en';
    // Attach to an existing recorder immediately. Keep up to 30 s of its
    // beginning while the worker loads. Longer stalls require the full Blob.
    this.#language = language;
    this.#loading = true;
    this.#started = performance.now();
    const capture = this.microphone.start();
    const [limits] = await Promise.all([this.client.startLive(language, { maxSamples: this.maxSamples }), capture]);
    this.#loading = false;
    this.#catchingUp = this.#pendingSamples > 32000;
    if (this.#cancelled) return;
    if (!this.onSegment && limits?.maxSeconds * 16000 < this.maxSamples) {
      throw new RangeError('The engine cannot process the entire configured recording live.');
    }
    if (this.#queue.length) this.#drain();
  }
  #enqueue(pcm) {
    if (!this.#accepting || this.#cancelled) return;
    if (this.#pendingSamples + pcm.length > (this.onSegment || this.#loading || this.#catchingUp ? 480000 : 32000)) {
      this.#accepting = false;
      this.#truncated = true;
      this.onLimit('This device cannot keep up with live transcription. Recording stopped. Audio received so far will be kept.');
      return;
    }
    this.#pendingSamples += pcm.length;
    this.#peakPendingSamples = Math.max(this.#peakPendingSamples, this.#pendingSamples);
    this.#queue.push(pcm);
    if (!this.#loading) this.#drain();
  }
  #drain() {
    if (this.#draining) return this.#draining;
    this.#draining = (async () => {
      while (this.#queue.length && !this.#cancelled) {
        let pcm = this.#queue.shift();
        // Catch up after an expensive bilingual pass without discarding audio.
        if (this.onSegment && this.#pendingSamples >= 16000 && this.#queue.length
            && pcm.length + this.#queue[0].length <= 4096) {
          const next = this.#queue.shift();
          const joined = new Float32Array(pcm.length + next.length);
          joined.set(pcm);
          joined.set(next, pcm.length);
          pcm = joined;
        }
        if (this.onSegment && (this.#rotate || this.#segmentSamples + pcm.length > LIMITS.durationSeconds * LIMITS.sampleRate)) {
          const segment = await this.client.finishLive();
          if (this.#cancelled) return;
          this.onSegment(segment);
          if (this.#cancelled) return;
          this.#words = [];
          this.#stable = [];
          this.#partial = [];
          this.#segmentSamples = 0;
          this.#rotate = false;
          await this.client.startLive(this.#language);
          if (this.#cancelled) return;
        }
        const length = pcm.length;
        const backlog = this.#catchingUp ? 0 : (this.#pendingSamples - length) / 16000;
        const update = await this.client.pushLive(pcm, backlog);
        this.#pendingSamples -= length;
        if (this.onSegment) {
          this.#segmentSamples += length;
          // Prefer a sentence boundary. The worklet keeps recording during rotation.
          this.#rotate = this.#segmentSamples >= 45 * LIMITS.sampleRate && update.events.some(event => event.type === 'commit');
        }
        if (this.#pendingSamples <= 32000) this.#catchingUp = false;
        const previous = this.#stable.length;
        if (update.checkpoint) {
          this.#stable = update.checkpoint.words.slice();
          this.#words = this.#stable.slice();
          this.#partial = [];
        }
        if (this.#cancelled) return;
        for (const event of update.events) {
          const shift = update.durationSeconds - (update.partSeconds ?? update.durationSeconds);
          const absolute = word => shift ? { ...word, start: word.start + shift, end: word.end + shift } : word;
          if (event.type === 'commit') {
            this.#words.push(...event.words.map(absolute));
            this.#partial = [];
          } else if (event.type === 'partial') this.#partial = [...event.open, ...event.tail].map(absolute);
        }
        // Mixed previews can change language during the checkpoint pass.
        if (!this.#mixed) this.#stable = this.#words;
        const committedWords = this.#stable.slice();
        const partialWords = [...this.#words.slice(committedWords.length), ...this.#partial];
        const committedText = textFromWords(committedWords);
        const partialText = textFromWords(partialWords);
        const text = committedText + (committedText && partialText && !partialWords[0].join ? ' ' : '') + partialText;
        if (text && this.#firstTextMs === undefined) this.#firstTextMs = performance.now() - this.#started;
        this.onPartial({ text, committedText, partialText, committedWords, partialWords,
          newCommittedWords: committedWords.slice(previous), checkpoint: update.checkpoint, seconds: update.durationSeconds, pendingSeconds: this.#pendingSamples / 16000 });
      }
    })().catch(error => {
      this.#accepting = false;
      this.#failure = error;
      if (!this.#cancelled) this.onError(error);
    }).finally(() => { this.#draining = undefined; });
    return this.#draining;
  }
  stop() {
    if (this.#finishing) return this.#finishing;
    this.#finishing = (async () => {
      await this.microphone.stop(); // Flush the final partial audio block before finishing ASR.
      this.#accepting = false;
      await this.#drain();
      if (this.#failure) throw this.#failure;
      if (this.#cancelled) throw new DOMException('Canceled', 'AbortError');
      const result = await this.client.finishLive();
      result.metrics.firstPartialMs = this.#firstTextMs ?? null;
      result.metrics.pendingPcmPeakBytes = this.#peakPendingSamples * 4;
      result.truncatedByBackpressure = this.#truncated;
      result.complete = result.complete !== false && !this.#truncated && !this.#captureLimitReached;
      return result;
    })();
    return this.#finishing;
  }
  cancel() {
    this.#cancelled = true;
    this.#accepting = false;
    this.#stable = this.#partial = [];
    this.#queue.length = 0;
    this.#words = [];
    this.microphone.cancel();
  }
}
