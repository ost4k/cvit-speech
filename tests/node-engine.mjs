// Complementary real-WASM check. This does not qualify any browser or its audio decoder.
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { inspectWav } from '../app/core.mjs';
import { MODEL } from '../app/model-manifest.mjs';

const fixtures = JSON.parse(await readFile('tests/fixtures/human-manifest.json', 'utf8'));
globalThis.self = globalThis;
let reply;
const percentages = [];
globalThis.postMessage = message => { if (message.percent !== undefined) percentages.push(message.percent); if (['error', 'result'].includes(message.type)) reply = message; };
const requested = new Set();
const stored = new Map();
globalThis.caches = { open: async () => ({
  async match(key) { return stored.has(key) ? new Response(stored.get(key)) : undefined; },
  async put(key, response) { stored.set(key, await response.arrayBuffer()); },
  async delete(key) { return stored.delete(key); },
}) };
globalThis.fetch = async url => {
  const name = basename(new URL(url).pathname);
  requested.add(name);
  assert.ok(name === 'cvit-speech.wasm' || Object.hasOwn(MODEL.files, name));
  return new Response(await readFile(resolve('.local/artifacts/demo/assets', name)));
};
await import('../.local/artifacts/demo/speech-worker.mjs');

async function call(type, payload = {}) {
  reply = undefined;
  await self.onmessage({ data: { id: 1, type, ...payload } });
  if (reply?.type === 'error') throw new Error(reply.message);
  assert.equal(reply?.type, 'result');
  return reply.result;
}

async function fixturePcm(name) {
  const bytes = await readFile(`tests/fixtures/human-${name}.wav`);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const info = inspectWav(buffer);
  assert.equal(info.channels, 1);
  const view = new DataView(buffer);
  let offset = 12;
  while (String.fromCharCode(...new Uint8Array(buffer, offset, 4)) !== 'data') offset += 8 + view.getUint32(offset + 4, true) + view.getUint32(offset + 4, true) % 2;
  const pcm = new Float32Array(Math.floor(info.duration * 16000));
  for (let i = 0; i < pcm.length; i++) {
    const position = i * info.rate / 16000;
    const left = Math.floor(position), right = Math.min(left + 1, info.frames - 1), fraction = position - left;
    pcm[i] = (view.getInt16(offset + 8 + left * 2, true) * (1 - fraction) + view.getInt16(offset + 8 + right * 2, true) * fraction) / 32768;
  }
  return pcm;
}

const load = await call('load');
assert.equal(load.apiVersion, 10);
assert.equal(percentages.at(-1), 100);
assert.ok(percentages.some(p => p > 0 && p < 100));
assert.deepEqual(percentages, [...percentages].sort((a, b) => a - b));
const runs = [];
for (const [fixture, language] of [['uk', 'uk'], ['en', 'en'], ['mixed', 'uk,en']]) {
  const output = await call('transcribe', { pcm: await fixturePcm(fixture), language });
  assert.ok(output.words.length > 3);
  if (fixture !== 'en') assert.match(output.text, /[А-Яа-яІіЇїЄє]/u);
  if (fixture !== 'uk') assert.match(output.text, /[A-Za-z]/);
  assert.equal(requested.has('tinylid.bin.gz'), fixture === 'mixed');
  const run = { fixture, reference: fixtures[fixture].reference, ...output, nodeRssSnapshotBytes: process.memoryUsage().rss };
  runs.push(run);
  console.log(`${fixture}: ${output.durationSeconds.toFixed(2)}s audio; ${(output.metrics.inferenceMs / 1000).toFixed(2)}s ASR; RTF ${output.metrics.realTimeFactor.toFixed(3)}; WASM ${(output.metrics.wasmLinearMemoryPeakBytes / 1048576).toFixed(1)} MiB`);
  console.log(output.text);
}
const liveRuns = [];
for (const [fixture, language] of [['uk', 'uk'], ['en', 'en'], ['mixed', 'uk,en']]) {
  await call('live-start', { language });
  const pcm = await fixturePcm(fixture);
  let partialEvents = 0;
  for (let offset = 0; offset < pcm.length; offset += 2048) {
    const update = await call('live-push', { pcm: pcm.slice(offset, offset + 2048) });
    partialEvents += update.events.filter(e => e.type === 'partial' && e.open.length + e.tail.length > 0).length;
  }
  const output = await call('live-finish');
  assert.ok(output.words.length > 3);
  assert.ok(partialEvents > 0);
  assert.equal(output.mode, 'live');
  if (fixture === 'mixed') {
    assert.match(output.text, /[\u0400-\u04ff]/u);
    assert.match(output.text, /[A-Za-z]/);
  }
  liveRuns.push({ fixture, partialEvents, ...output });
  console.log(`live ${fixture}: ${partialEvents} partial updates, ${output.words.length} final words, RTF ${output.metrics.realTimeFactor.toFixed(3)}`);
}
await mkdir('.local/reports', { recursive: true });
await writeFile('.local/reports/node-engine.json', JSON.stringify({ runtime: process.version, load, runs, liveRuns,
  caveat: 'Node real-WASM smoke using a test-only linear PCM resampler. Not browser decoding, UI, cache, network privacy or device qualification.' }, null, 2) + '\n');
console.log('PASS: real TinyASR WASM recognizes public UK/EN/sentence-switched mixed speech. Browser qualification remains separate.');

// A fresh worker verifies cached bytes without emitting a second download.
await import('../.local/artifacts/demo/speech-worker.mjs?warm');
percentages.length = 0;
requested.clear();
const warm = await call('load');
assert.equal(warm.cacheHits, 3);
assert.equal(requested.size, 0);
assert.deepEqual(percentages, [100]); // ready only
const vadKey = [...stored.keys()].find(key => key.endsWith('/silero_vad.onnx.gz'));
stored.delete(vadKey);
await import('../.local/artifacts/demo/speech-worker.mjs?helper');
percentages.length = 0;
assert.equal((await call('load', { cacheOnly: true })).cacheMiss, true);
assert.equal(requested.size, 0);
assert.deepEqual(percentages, []);
await import('../.local/artifacts/demo/speech-worker.mjs?partial');
percentages.length = 0;
assert.equal((await call('load')).cacheHits, 2);
assert.deepEqual([...requested], ['silero_vad.onnx.gz']);
assert.equal(percentages[0], 0);
assert.equal(percentages.at(-1), 100);
stored.set(vadKey, new Uint8Array([1]));
await import('../.local/artifacts/demo/speech-worker.mjs?damaged');
await assert.rejects(call('load'), /checksum/);
assert.equal(stored.has(vadKey), false);
