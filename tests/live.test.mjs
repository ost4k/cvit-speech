import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { cachedAsset } from '../app/model-manifest.mjs';

test('verified cache lookup survives SDK changes without crossing origins or WASM hashes', async () => {
  const key = rev => 'https://example.org/static/dist/chat/speech/' + rev.repeat(40) + '/assets/speech.wasm?sha256=123';
  const old = { url: key('a') };
  const cache = { match: async r => r === old ? 'hit' : undefined, keys: async () => [old] };
  assert.equal(await cachedAsset(cache, key('b')), 'hit');
  assert.equal(await cachedAsset(cache, key('b') + '4'), undefined);
  assert.equal(await cachedAsset(cache, key('b').replace('example.org', 'other.org')), undefined);
});

import { AttachmentPool } from '../app/browser-runtime.mjs';
import { LiveDictation } from '../app/live-dictation.mjs';
import { createLocalSpeech } from '@cvit/speech/browser';

test('AudioWorklet flushes its final block and caps capture at exactly 120 seconds', async () => {
  let Processor;
  let total = 0, limits = 0, stops = 0;
  const context = vm.createContext({ Float32Array, AudioWorkletProcessor: class {
    constructor() { this.port = { postMessage(data) {
      if (data.type === 'pcm') total += data.pcm.length;
      if (data.type === 'limit') limits++;
      if (data.type === 'stopped') stops++;
    } }; }
  }, registerProcessor(_name, constructor) { Processor = constructor; } });
  vm.runInContext(await readFile(new URL('../app/microphone-worklet.mjs', import.meta.url), 'utf8'), context);
  const processor = new Processor({ processorOptions: { maxSamples: 120 * 16000 } });
  const block = new Float32Array(128);
  for (let i = 0; i < 16000; i++) processor.process([[block]]);
  assert.equal(total, 120 * 16000);
  assert.equal(limits, 1);
  processor.port.onmessage({ data: 'stop' });
  assert.equal(stops, 1);
  assert.equal(total, 120 * 16000);
  const tail = new Processor();
  tail.process([[new Float32Array(123)]]);
  tail.port.onmessage({ data: 'stop' });
  assert.equal(total, 120 * 16000 + 123);
});

test('live backpressure bounds queued PCM and reports truncation rather than silently dropping audio', async () => {
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  let first = true, limitMessage, pushed = 0;
  const client = {
    async startLive() {},
    async pushLive(pcm) {
      if (first) { first = false; await blocked; }
      pushed += pcm.length;
      return { events: [], durationSeconds: pushed / 16000 };
    },
    async finishLive() { return { metrics: {} }; },
  };
  const dictation = new LiveDictation(client, { onPartial() {}, onError(error) { throw error; }, onLimit(message) { limitMessage = message; } });
  dictation.microphone.start = async () => {};
  dictation.microphone.stop = async () => {};
  await dictation.start('uk');
  for (let i = 0; i < 30; i++) dictation.microphone.onSamples(new Float32Array(2048));
  assert.match(limitMessage, /cannot keep up/);
  release();
  const result = await dictation.stop();
  assert.ok(result.metrics.pendingPcmPeakBytes <= 32000 * 4);
  assert.equal(result.truncatedByBackpressure, true);
  assert.equal(result.complete, false);
  assert.equal(pushed, 15 * 2048);
});

test('live preview separates stable deltas, revisable mixed text and final microphone flush', async () => {
  for (const language of ['uk', 'uk,en']) {
    const updates = [];
    const word = text => ({ text, start: 0, end: 1 });
    const pushes = [
      { events: [{ type: 'commit', words: [word('one')] }, { type: 'partial', open: [], tail: [word('two')] }] },
      { events: [] },
      { checkpoint: { words: [word(language === 'uk' ? 'one' : 'один')] },
        events: [{ type: 'commit', words: [word('two')] }], durationSeconds: 3, partSeconds: 1 },
    ];
    const session = new LiveDictation({ async startLive() {}, async pushLive() { return pushes.shift(); },
      async finishLive() { return { text: 'final', metrics: {} }; } },
    { onPartial: update => updates.push(update), onLimit: assert.fail, onError: assert.fail });
    session.microphone.start = async () => {};
    const feed = () => session.microphone.onSamples(new Float32Array(100));
    session.microphone.stop = async () => feed();
    await session.start(language);
    feed(); feed();
    assert.equal((await session.stop()).text, 'final');
    assert.equal(updates[1].text, 'one two');
    assert.equal(updates[0].committedText, language === 'uk' ? 'one' : '');
    assert.equal(updates[1].newCommittedWords.length, 0);
    assert.equal(updates[2].newCommittedWords[0].text, language === 'uk' ? 'two' : 'один');
    assert.equal(updates[2].checkpoint.words.length, 1);
    assert.equal([...updates[2].committedWords, ...updates[2].partialWords].at(-1).start, 2);
  }
});

test('continuous dictation survives stalls and rolls over an hour without losing the final block', async () => {
  let unblock, samples = 0, total = 0, segments = 0;
  const stall = new Promise(resolve => { unblock = resolve; });
  const session = new LiveDictation({
    async startLive() { samples = 0; return { maxSeconds: 3600 }; },
    async pushLive(pcm) {
      await stall;
      samples += pcm.length;
      assert.ok(pcm.length <= 4096 && samples <= 120 * 16000);
      return { durationSeconds: samples / 16000, events: [] };
    },
    async finishLive() { return { metrics: {}, samples }; },
  }, { maxSamples: Infinity, onPartial() {}, onSegment(result) { segments++; total += result.samples; },
    onLimit: assert.fail, onError: assert.fail });
  session.microphone.start = async () => {};
  session.microphone.stop = async () => session.microphone.onSamples(new Float32Array(123));
  await session.start('uk,en');
  for (let i = 0; i < 29_000; i++) {
    session.microphone.onSamples(new Float32Array(2048));
    if (i === 59) unblock();
    if (i % 60 === 59) await new Promise(resolve => setImmediate(resolve));
  }
  const end = await session.stop();
  assert.ok(segments >= 30);
  assert.equal(total + end.samples, 29_000 * 2048 + 123);
  assert.ok(end.metrics.pendingPcmPeakBytes <= 480000 * 4);
});

test('cancelling while microphone permission is pending prevents a late capture from becoming active', async () => {
  let allow;
  const permission = new Promise(resolve => { allow = resolve; });
  let cancelled = 0, updates = 0;
  const dictation = new LiveDictation({ async startLive() {} }, { onPartial() { updates++; }, onLimit() {}, onError() {} });
  dictation.microphone.start = () => permission;
  dictation.microphone.cancel = () => { cancelled++; };
  const starting = dictation.start('uk');
  await Promise.resolve();
  dictation.cancel();
  allow();
  await starting;
  dictation.microphone.onSamples(new Float32Array(2048));
  assert.ok(cancelled >= 1);
  assert.equal(updates, 0);
});

test('the browser entry point sends local attachment PCM only to the supplied engine and discards stale results', async () => {
  const source = new Blob(['media'], { type: 'video/mp4' });
  const abort = new AbortController();
  let unblock;
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  let cancellations = 0;
  const speech = createLocalSpeech({
    async decodeAttachment(blob, options) {
      assert.equal(blob, source);
      assert.equal(options.sampleRate, 16000);
      return new Float32Array([0.5]);
    },
    createEngine: () => ({
      async transcribe(pcm, language) {
        assert.deepEqual([...pcm], [0.5]);
        assert.equal(language, 'uk');
        entered();
        await new Promise(resolve => { unblock = resolve; });
        return { words: [] };
      },
      cancel() { cancellations++; },
    }),
  });
  const pending = speech.transcribeAttachment(source, { language: 'uk', signal: abort.signal });
  await started;
  abort.abort();
  unblock();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(cancellations, 1);
});

test('stopping live speech releases its worklet while leaving the recorder stream and context usable', async t => {
  const track = new EventTarget();
  track.readyState = 'live';
  track.stop = t.mock.fn();
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
  const source = { connect: t.mock.fn(), disconnect: t.mock.fn() };
  const context = {
    sampleRate: 16000, state: 'running', resume: async () => {},
    audioWorklet: { addModule: async () => {} },
    createMediaStreamSource(input) { assert.equal(input, stream); return source; },
    close: t.mock.fn(),
  };
  const savedWorklet = globalThis.AudioWorkletNode;
  t.after(() => { globalThis.AudioWorkletNode = savedWorklet; });
  const closePort = t.mock.fn();
  let durationLimit;
  globalThis.AudioWorkletNode = class {
    constructor(_context, _name, { processorOptions }) {
      durationLimit = processorOptions.maxSamples;
      this.port = { close: closePort, postMessage: () => this.port.onmessage({ data: { type: 'stopped' } }) };
    }
    connect() {}
    disconnect() {}
  };
  const cancel = t.mock.fn();
  const speech = createLocalSpeech({
    createEngine: () => ({ async startLive() {}, async finishLive() { return { words: [], metrics: {} }; }, cancel }),
  });
  const session = await speech.startLive({ stream, audioContext: context, language: 'uk' });
  await session.stop();
  assert.equal(durationLimit, 3600 * 16000);
  assert.equal(track.stop.mock.callCount(), 0);
  assert.equal(context.close.mock.callCount(), 0);
  assert.equal(source.disconnect.mock.callCount(), 1);
  assert.equal(closePort.mock.callCount(), 1);
  assert.equal(cancel.mock.callCount(), 1);
});

test('attachment transcription covers an entire ten-minute voice note with absolute timings', async () => {
  const duration = 600;
  const rate = 16000;
  let endRead;
  let windows = 0;
  const speech = createLocalSpeech({
    async decodeAttachment(_blob, { maxSamples }) {
      assert.equal(maxSamples, duration * rate);
      return {
        length: maxSamples,
        read(start, end) {
          endRead = end;
          assert.ok(end - start <= 60 * rate);
          return new Float32Array(end - start);
        },
      };
    },
    createEngine: () => ({
      async transcribe(pcm) {
        windows++;
        return { words: [{ text: 'word', start: pcm.length / rate - 3, end: pcm.length / rate - 2 }] };
      },
      cancel() {},
    }),
  });
  const result = await speech.transcribeAttachment(new Blob(['voice'], { type: 'audio/ogg' }), { expectedDurationSeconds: duration, limits: { maxBytes: 5000000, maxDurationSeconds: duration } });
  assert.equal(endRead, duration * rate);
  assert.equal(windows, 11);
  assert.equal(result.complete, true);
  assert.equal(result.durationSeconds, duration);
  assert.equal(result.words.at(-1).start, 597);
});

test('a short decoded window cannot be reported as a complete attachment', async () => {
  const speech = createLocalSpeech({
    async decodeAttachment() { return { length: 4, read: () => new Float32Array(3) }; },
    createEngine: () => ({ cancel() {} }),
  });
  await assert.rejects(speech.transcribeAttachment(new Blob(['voice'])), /entire requested window/);
});

test('interactive speech follows seeks, credits overlap only once and assembles words chronologically', async () => {
  const rate = 16000;
  const reads = [], updates = [];
  let time = 17, closed = false;
  const speech = createLocalSpeech({
    decodeAttachment(_blob, { expectedDurationSeconds }) {
      assert.equal(expectedDurationSeconds, 28);
      return {
        length: 28 * rate,
        read(start, end) {
          reads.push(start / rate);
          assert.equal(end - start, 12 * rate);
          return new Float32Array(end - start);
        },
        async close() { closed = true; },
      };
    },
    createEngine: () => ({
      transcribe(_pcm, _language, progress) {
        progress(0.5);
        progress(1);
        return { words: Array.from({ length: 6 }, (_, i) => ({
          text: 'say', start: 2 * i, end: 2 * i + 1,
        })) };
      },
      cancel() {},
    }),
  });
  const result = await speech.transcribeAttachment(new Blob(['voice']), {
    expectedDurationSeconds: 28,
    getPlaybackTime: () => time,
    onProgress(update) {
      updates.push(update);
      if (update.words.length) time = 22;
      if (update.percent === 100) assert.equal(closed, true);
    },
  });
  assert.deepEqual(reads, [8, 16, 0]);
  assert.deepEqual(updates.map(item => item.percent), [0, 14, 28, 28, 42, 64, 64, 85, 99, 100]);
  assert.deepEqual(updates[3].words.map(word => word.start), [10, 12, 14, 16]);
  assert.deepEqual(result.words.map(word => word.start), Array.from({ length: 14 }, (_, i) => 2 * i));
  assert.deepEqual(updates.at(-1).words, result.words);
});

test('aborting from a caption update closes the decoder and suppresses late progress', async () => {
  const abort = new AbortController();
  const updates = [];
  let closed = 0, cancelled = 0, late;
  const speech = createLocalSpeech({
    decodeAttachment: () => ({
      length: 30 * 16000, read: (start, end) => new Float32Array(end - start), close() { closed++; },
    }),
    createEngine: () => ({
      transcribe(_pcm, _language, progress) {
        late = progress;
        return { words: [{ text: 'word', start: 1, end: 2 }] };
      },
      cancel() { cancelled++; },
    }),
  });
  await assert.rejects(speech.transcribeAttachment(new Blob(['audio']), {
    signal: abort.signal,
    onProgress({ percent, words }) {
      updates.push(percent);
      if (words.length) abort.abort();
    },
  }), { name: 'AbortError' });
  late(1);
  assert.deepEqual(updates, [0, 33]);
  assert.equal(closed, 1);
  assert.equal(cancelled, 1);
});

test('a decoded prefix is rejected when it is shorter than the verified message duration', async () => {
  const speech = createLocalSpeech({
    async decodeAttachment() { return new Float32Array(120 * 16000); },
    createEngine() { assert.fail('Do not start speech recognition for an incomplete decode'); },
  });
  await assert.rejects(
    speech.transcribeAttachment(new Blob(['voice']), { expectedDurationSeconds: 600 }),
    /does not match the attachment duration/,
  );
});

test('a borrowed microphone captures the opening while the engine loads', async () => {
  const loading = Promise.withResolvers();
  const seen = [];
  const dictation = new LiveDictation({
    startLive: () => loading.promise,
    async pushLive(pcm) { seen.push(pcm[0]); return { events: [], durationSeconds: seen.length }; },
    async finishLive() { return { metrics: {} }; },
  }, { maxSamples: 3600 * 16000, onPartial() {}, onLimit: assert.fail, onError: assert.fail });
  dictation.microphone.start = async () => {
    for (let i = 1; i <= 24; i++) dictation.microphone.onSamples(new Float32Array(2048).fill(i));
  };
  dictation.microphone.stop = async () => {};
  const started = dictation.start('uk');
  assert.deepEqual(seen, []);
  loading.resolve({ maxSeconds: 3600 });
  await started;
  assert.equal((await dictation.stop()).complete, true);
  assert.deepEqual(seen, Array.from({length: 24}, (_, i) => i + 1));
});

test('browser entry reuses a warm worker and unloads it on idle', async t => {
  const previous = globalThis.Worker;
  t.after(() => { globalThis.Worker = previous; });
  let created = 0, terminated = 0;
  globalThis.Worker = class {
    constructor() { created++; queueMicrotask(() => this.onmessage({ data: { type: 'ready' } })); }
    terminate() { terminated++; }
    postMessage({ id }) { queueMicrotask(() => this.onmessage({ data: { id, type: 'result', result: { words: [] } } })); }
  };
  const speech = createLocalSpeech({ idleMs: 20, decodeAttachment: () => new Float32Array(16000) });
  for (let i = 0; i < 2; i++) await speech.transcribeAttachment(new Blob(['audio']));
  assert.equal(created, 1);
  assert.equal(terminated, 0);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(terminated, 1);
  speech.dispose();
});

test('attachment spans the entire hour and rejects unsafe sample counts', async () => {
  let last = 0;
  const speech = createLocalSpeech({
    createEngine: () => ({ transcribe: () => ({ words: [] }), cancel() {} }),
    decodeAttachment: () => ({ length: 57600000, read(start, end) {
      assert.ok(end - start <= 960000); last = end; return new Float32Array(end - start);
    } }),
  });
  const result = await speech.transcribeAttachment(new Blob(['audio']));
  assert.equal(result.durationSeconds, 3600);
  assert.equal(last, 57600000);
  const extended = { maxBytes: 200_000_000, maxDurationSeconds: 7200 };
  const reader = createLocalSpeech({
    createEngine: () => ({ transcribe: () => ({ words: [] }), cancel() {} }),
    decodeAttachment: () => ({ length: 57600001, read(start, end) {
      assert.ok(end - start <= 960000);
      return new Float32Array(end - start);
    } }),
  });
  const blob = new Blob(['voice']);
  await assert.rejects(reader.transcribeAttachment(blob), RangeError);
  await assert.rejects(reader.transcribeAttachment(blob, { limits: { maxBytes: 3 } }), RangeError);
  const longer = await reader.transcribeAttachment(blob, { limits: extended });
  assert.ok(longer.durationSeconds > 3600);
  await assert.rejects(speech.startLive({ maxDurationSeconds: Number.MAX_SAFE_INTEGER }), RangeError);
});

test('thirteen-minute interactive audio decodes each sample once while keeping context for ASR', async () => {
  const rate = 16000;
  let next = 0, reads = 0, cost = 0, covered = 0, lastPercent = -1;
  const speech = createLocalSpeech({
    decodeAttachment: () => ({
      length: 780 * rate,
      read(start, end) {
        assert.equal(start, next);
        next = end;
        reads++;
        const data = new Float32Array(end - start);
        for (let i = 0; i < data.length; i++) data[i] = start + i;
        return data;
      },
    }),
    createEngine: () => ({
      transcribe(pcm, language, progress, timing) {
        assert.equal(pcm[0], next - pcm.length);
        assert.equal(pcm.at(-1), next - 1);
        assert.equal(pcm[4 * rate - 1], pcm[4 * rate] - 1);
        assert.ok(timing.decodeMs >= 0);
        covered += timing.coveredSeconds;
        cost += pcm.length / rate;
        progress(0.5);
        const words = Array.from({ length: pcm.length / rate }, (_, i) => ({ text: 'a', start: i, end: i + 1 }));
        structuredClone(pcm, { transfer: [pcm.buffer] });
        return { words };
      },
      cancel() {},
    }),
  });
  const result = await speech.transcribeAttachment(new Blob(['audio']), {
    getPlaybackTime: () => 0,
    onProgress({ percent }) { assert.ok(percent >= lastPercent); lastPercent = percent; },
  });
  assert.equal(lastPercent, 100);
  assert.equal(covered, 780);
  assert.equal(next, 780 * rate);
  assert.equal(reads, 33);
  assert.equal(cost, 908);
  assert.deepEqual(result.words.map(word => word.start), Array.from({ length: 780 }, (_, i) => i));
});

test('a long recording seek drops the cached PCM tail and keeps ownership sorted', async () => {
  const rate = 16000;
  const reads = [];
  const speech = createLocalSpeech({
    decodeAttachment: () => ({
      length: 160 * rate,
      read(start, end) {
        reads.push([start / rate, end / rate]);
        return new Float32Array(end - start).fill(start);
      },
    }),
    createEngine: () => ({
      transcribe(pcm) {
        if (reads.length === 2) assert.equal(pcm[0], 80 * rate);
        return { words: Array.from({ length: pcm.length / rate }, (_, i) => ({ text: 'a', start: i, end: i + 1 })) };
      },
      cancel() {},
    }),
  });
  const result = await speech.transcribeAttachment(new Blob(['audio']), {
    getPlaybackTime: () => reads.length ? 83 : 0,
  });
  assert.deepEqual(reads.slice(0, 3), [[0, 12], [80, 92], [92, 116]]);
  assert.deepEqual(result.words.map(word => word.start), Array.from({ length: 160 }, (_, i) => i));
});


test('adaptive trials require enough work and roll back poor gains or sustained slowdown', () => {
  const pool = new AttachmentPool(4);
  function round(ms, remaining = 500) {
    for (let i = 0; i < pool.size; i++) pool.observe(i, pool.epoch, 24, ms);
    return pool.decide(remaining);
  }
  assert.equal(round(24000, 47), 0);
  assert.equal(round(24000), 1);
  pool.resize(1);
  pool.observe(0, 0, 24, 10);
  pool.observe(1, 1, 24, 44000);
  assert.equal(pool.decide(500), 0);
  assert.equal(round(44000), -1);
  pool.resize(-1);
  assert.equal(round(24000), 0);
  assert.equal(round(24000), 0);
  for (let n = 1; n < 4; n++) {
    assert.equal(round(24000), 1);
    pool.resize(1);
  }
  assert.equal(round(24000), 0);
  assert.equal(round(36000), 0);
  assert.equal(round(36000), -1);
});

test('mobile policy respects UI pressure, previous results, minimum speed and 15% gain', () => {
  let busy = false;
  const pool = new AttachmentPool(3, { minGain: 0.15, minSpeed: 1.5, preferred: 1, underPressure: () => busy });
  function measure(ms) {
    for (let i = 0; i < pool.size; i++) pool.observe(i, pool.epoch, 24, ms);
    return pool.decide(500);
  }
  assert.equal(measure(20000), 0);
  assert.equal(measure(10000), 0);
  assert.equal(measure(10000), 0);
  assert.equal(measure(10000), 1);
  pool.resize(1);
  assert.equal(measure(18000), -1);
  pool.resize(-1);
  assert.equal(pool.confirmed, 1);
  assert.equal(measure(10000), 0);
  assert.equal(measure(10000), 0);
  assert.equal(measure(10000), 1);
  pool.resize(1);
  assert.equal(measure(14000), 1);
  assert.equal(pool.confirmed, 2);
  pool.resize(1);
  busy = true;
  assert.equal(pool.decide(500), -1);
  pool.resize(-1);
  assert.equal(pool.decide(500), -1);
  pool.resize(-1);
  assert.equal(pool.confirmed, 1);
  assert.equal(measure(10000), 0);
});

test('adaptive attachment grows to four, retires an idle helper and preserves coverage', async t => {
  let now = 0, size = 1, peak = 1, retired = 0;
  t.mock.method(performance, 'now', () => now);
  const lane = () => {
    let active = false;
    return {
      async transcribe() {
        active = true;
        const end = now + (size === 4 ? 50000 : 24000);
        await new Promise(resolve => setImmediate(resolve));
        now = Math.max(now, end);
        active = false;
        return { words: [{ text: 'word', start: 3, end: 4 }] };
      },
      retire() { assert.equal(active, false); size--; retired++; },
    };
  };
  const speech = createLocalSpeech({
    createEngine: () => ({
      ...lane(), cancel() {},
      async extraWorkers(language, count) {
        assert.equal(count, 1);
        peak = Math.max(peak, ++size);
        return [lane()];
      },
    }),
    decodeAttachment: () => ({
      length: 600 * 16000, read: (start, end) => new Float32Array(end - start),
    }),
  });
  const result = await speech.transcribeAttachment(new Blob(['audio']), {
    attachmentWorkers: 4, adaptiveWorkers: true, onProgress() {},
  });
  assert.equal(peak, 4);
  assert.ok(retired > 0);
  assert.deepEqual(result.words.map(word => word.start), [3, ...Array.from({ length: 25 }, (_, i) => 11 + 24 * i)]);
});

function parallelFixture(t, { cacheMiss = false, mode = 'success' } = {}) {
  const original = globalThis.Worker;
  const events = [], updates = [], workers = [], blocked = [], loads = [];
  const controller = new AbortController();
  let calls = 0, reading = false, closed = false, active = 0, peak = 0;
  t.after(() => { globalThis.Worker = original; });
  globalThis.Worker = class {
    constructor() {
      workers.push(this);
      queueMicrotask(() => this.onmessage({ data: { type: 'ready' } }));
    }
    terminate() { this.stopped = true; }
    postMessage({ type, id, cacheOnly, language, pcm }) {
      const send = data => this.onmessage?.({ data: { id, ...data } });
      if (type === 'load') {
        loads.push({ cacheOnly, language });
        events.push(cacheOnly ? 'helper' : 'primary');
        queueMicrotask(() => send({ type: 'result', result: { cacheMiss: cacheOnly && cacheMiss } }));
        return;
      }
      const index = calls++;
      active++;
      peak = Math.max(peak, active);
      const finish = () => {
        active--;
        send({ type: 'result', result: { words: [{ text: String(index), start: 3, end: 4 }] } });
      };
      queueMicrotask(() => {
        send({ type: 'progress', fraction: 0.5 });
        if (!cacheMiss && (index === 1 || index === 2)) blocked.push(finish);
        else if (index === 3 && mode === 'error') send({ type: 'error', message: 'Recognition failed' });
        else if (index === 3 && mode === 'abort') controller.abort();
        else {
          finish();
          if (index === 4) for (const resume of blocked.reverse()) resume();
        }
      });
    }
  };
  const speech = createLocalSpeech({
    decodeAttachment: () => ({
      length: 44 * 16000,
      async read(start, end) {
        assert.equal(reading, false);
        reading = true;
        await Promise.resolve();
        reading = false;
        return new Float32Array(end - start);
      },
      close() { assert.equal(reading, false); closed = true; },
    }),
  });
  t.after(() => speech.dispose());
  const result = speech.transcribeAttachment(new Blob(['audio']), {
    attachmentWorkers: 3,
    signal: controller.signal,
    language: 'uk,en',
    onProgress({ percent, words }) {
      updates.push({ percent, text: words.map(w => w.text).join('') });
      if (words.length) events.push('captions');
    },
  });
  return { result, events, updates, workers, loads, blocked, peak: () => peak, closed: () => closed };
}

test('opt-in parallel workers load only after first captions and reassemble out-of-order results', async t => {
  for (const n of [0, 5, '2', 1.5]) assert.throws(() => createLocalSpeech({ attachmentWorkers: n }), RangeError);
  const job = parallelFixture(t);
  const result = await job.result;
  assert.deepEqual(job.events.slice(0, 4), ['primary', 'captions', 'helper', 'helper']);
  assert.deepEqual(job.loads.map(item => item.cacheOnly), [false, true, true]);
  assert.ok(job.loads.every(item => item.language === 'uk,en'));
  assert.equal(job.peak(), 3);
  assert.equal(result.text, '0 1 2 3 4');
  assert.deepEqual(result.words.map(word => word.start), [3, 11, 19, 27, 35]);
  assert.ok(job.updates.some(update => update.text === '03'));
  const progress = job.updates.map(update => update.percent);
  assert.deepEqual(progress, [...progress].sort((a, b) => a - b));
  assert.equal(progress.at(-1), 100);
  assert.ok(job.workers.slice(1).every(worker => worker.stopped));
  assert.equal(job.closed(), true);
});

test('missing helper assets leave the primary running alone', async t => {
  const job = parallelFixture(t, { cacheMiss: true });
  assert.equal((await job.result).text, '0 1 2 3 4');
  assert.equal(job.peak(), 1);
  assert.ok(job.workers.slice(1).every(worker => worker.stopped));
});

for (const mode of ['abort', 'error']) {
  test('parallel ' + mode + ' closes every lane without publishing a complete result', async t => {
    const job = parallelFixture(t, { mode });
    await assert.rejects(job.result, mode === 'abort' ? { name: 'AbortError' } : /Recognition failed/);
    assert.equal(job.peak(), 3);
    assert.ok(job.workers.every(worker => worker.stopped));
    assert.equal(job.closed(), true);
    const count = job.updates.length;
    for (const resume of job.blocked) resume();
    assert.equal(job.updates.length, count);
    assert.ok(job.updates.every(update => update.percent < 100));
  });
}
