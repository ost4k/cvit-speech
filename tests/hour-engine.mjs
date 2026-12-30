// Complementary real-WASM check. This does not qualify any browser or its audio decoder.
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { inspectWav } from '../app/core.mjs';
import { MODEL } from '../app/model-manifest.mjs';

const fixtures = JSON.parse(await readFile('tests/fixtures/human-manifest.json', 'utf8'));
globalThis.self = globalThis;
let reply;
globalThis.postMessage = message => { if (['error', 'result'].includes(message.type)) reply = message; };
const requested = new Set();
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

// Exercise 57,600,000 real samples without waiting for a wall-clock hour.
await call('load', { language: 'uk' });
const pcm = await fixturePcm('uk');
const total = 3600 * 16000;
const started = await call('live-start', { language: 'uk' });
assert.equal(started.maxSeconds, 3600);
let checkpoints = 0;
for (let i = 0; i < total; i += 4096) {
  const chunk = new Float32Array(Math.min(4096, total - i));
  if (i < pcm.length) chunk.set(pcm.subarray(i, i + chunk.length));
  if (i >= total - 160000) {
    const pos = i - (total - 160000);
    if (pos < pcm.length) chunk.set(pcm.subarray(pos, pos + chunk.length));
  }
  const update = await call('live-push', { pcm: chunk });
  if (update.checkpoint) checkpoints++;
}
await assert.rejects(call('live-push', { pcm: new Float32Array(1) }), /duration/);
const result = await call('live-finish');
assert.equal(result.durationSeconds, 3600);
assert.ok(checkpoints >= 29);
assert.ok(result.words[0].start < 10 && result.words.at(-1).start > 3590);
console.log({ checkpoints, words: result.words.length, duration: result.durationSeconds, peak: result.metrics.wasmLinearMemoryPeakBytes });
