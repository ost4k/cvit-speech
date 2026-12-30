import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { BOOK, inspectOpus, parseChapters, runAudiobook, appendBookPiece, bookRules } from '../app/audiobook.mjs';

const binary = await readFile(new URL('../.local/artifacts/demo/assets/cvit-speech.wasm', import.meta.url));
const { instance } = await WebAssembly.instantiate(binary, { env: { now: () => 0 } });
const rules = bookRules(instance.exports);

function fixture(size, duration, channels = 2) {
  let largest = 0;
  const copy = (bytes, at, text) => [...text].forEach((c, i) => { bytes[at + i] = c.charCodeAt(0); });
  return { size, get largestRead() { return largest; }, slice(start, end = size) {
    const length = Math.max(0, Math.min(end, size) - start);
    largest = Math.max(largest, length);
    return { async arrayBuffer() {
      const bytes = new Uint8Array(length);
      const view = new DataView(bytes.buffer);
      if (start === 0 && length >= 47) {
        copy(bytes, 0, 'OggS'); bytes[5] = 2; bytes[26] = 1; bytes[27] = 19;
        view.setUint32(14, 42, true); copy(bytes, 28, 'OpusHead'); bytes[36] = 1; bytes[37] = channels; view.setUint16(38, 312, true);
      }
      if (end >= size && length >= 29) {
        const at = length - 29;
        copy(bytes, at, 'OggS'); bytes[at + 5] = 4; bytes[at + 26] = 1; bytes[at + 27] = 1;
        view.setUint32(at + 14, 42, true); view.setBigUint64(at + 6, BigInt(duration * 48000 + 312), true);
      }
      return bytes.buffer;
    } };
  } };
}

test('chapter parser supports minute/hour timestamps, Unicode separators and rejects overlaps', () => {
  const chapters = parseChapters('Part 1\n00:00 - 33:54 – Chapter 1\n33:54 - 01:21:13 - Chapter 2');
  assert.equal(chapters.length, 2);
  assert.equal(chapters[1].end, 4873);
  assert.throws(() => parseChapters('00:00 - 10:00 - a\n09:00 - 12:00 - b'), /overlap/);
  assert.throws(() => parseChapters('00:99 - 10:00 - a'), /timestamp/);
});

test('large-file metadata reads only prefix/tail and has no 120-second or 32MiB admission cap', async () => {
  const file = fixture(1024 * 1024 * 1024, 10000);
  const info = await inspectOpus(file);
  assert.equal(info.durationSeconds, 10000);
  assert.ok(file.largestRead <= 131072);
  await assert.rejects(() => inspectOpus(fixture(1000, 10, 8)), /mono/);
});

test('audiobook pipeline bounds decode requests and PCM windows while preserving absolute times beyond two minutes', async () => {
  const file = fixture(5 * BOOK.readBytes, 150);
  let blocks = 0, freed = false, result, pauses = 0;
  const summary = await runAudiobook(file, {
    rules,
    language: 'uk',
    createDecoder: () => ({ ready: Promise.resolve(), async decode(bytes) {
      assert.ok(bytes.length <= BOOK.readBytes);
      blocks++;
      return { channelData: [new Float32Array(30 * 16000), new Float32Array(30 * 16000)], samplesDecoded: 30 * 16000, sampleRate: 16000, errors: [] };
    }, async flush() { return { samplesDecoded: 0, errors: [] }; }, free() { freed = true; } }),
    waitWhilePaused: async () => { pauses++; },
    transcribe: async pcm => {
      assert.ok(pcm.length <= 60 * 16000);
      const duration = pcm.length / 16000;
      return { words: Array.from({ length: Math.floor(duration / 2) }, (_, i) => ({ text: 'word', start: i * 2, end: i * 2 + 1 })),
        metrics: { inferenceMs: 100, wasmLinearMemoryPeakBytes: 100000 } };
    },
    onPiece: piece => { result = appendBookPiece(result, piece); },
  });
  assert.equal(blocks, 5);
  assert.equal(summary.complete, true);
  assert.equal(summary.durationSeconds, 150);
  assert.equal(summary.parts, 3);
  assert.ok(result.words.at(-1).end > 140);
  assert.equal(summary.metrics.pcmWindowBytes, 60 * 16000 * 4);
  assert.ok(pauses > blocks);
  assert.equal(freed, true);
});

test('decoder corruption aborts with a freed decoder and an honest partial result', async () => {
  let freed = false;
  await assert.rejects(() => runAudiobook(fixture(8192, 10), {
    rules,
    language: 'uk', createDecoder: () => ({ ready: Promise.resolve(), async decode() { return { errors: [{ message: 'bad packet' }] }; }, free() { freed = true; } }),
    transcribe() { throw new Error('must not decode corrupted input'); }, onPiece() {},
  }), /corrupt/);
  assert.equal(freed, true);
  assert.throws(() => appendBookPiece(undefined, { index: 2 }), /out of order/);
});

test('overlap uses word start ownership so an alternative crossing the seam cannot reorder or duplicate the earlier word', async () => {
  let result, calls = 0;
  await runAudiobook(fixture(3 * BOOK.readBytes, 90, 1), {
    rules,
    language: 'uk', createDecoder: () => ({ ready: Promise.resolve(), async decode() {
      return { channelData: [new Float32Array(30 * 16000)], samplesDecoded: 30 * 16000, sampleRate: 16000, errors: [] };
    }, async flush() { return { samplesDecoded: 0 }; }, free() {} }),
    transcribe: async () => ({
      words: ++calls === 1 ? [{ text: 'word', start: 57.8, end: 58 }] : [{ text: 'word', start: 1.7, end: 2.7 }, { text: 'next', start: 3, end: 4 }],
      metrics: { inferenceMs: 1, wasmLinearMemoryPeakBytes: 100 },
    }),
    onPiece: piece => { result = appendBookPiece(result, piece); },
  });
  assert.deepEqual(result.words.map(w => w.text), ['word', 'next']);
  assert.deepEqual(result.words.map(w => w.start), [57.8, 59]);
});

test('recovery replays decode history but skips ASR for verified checkpoint windows', async () => {
  let decodedBlocks = 0, calls = 0, part;
  const summary = await runAudiobook(fixture(3 * BOOK.readBytes, 90, 1), {
    rules,
    language: 'uk', resumeAtPart: 1,
    createDecoder: () => ({ ready: Promise.resolve(), async decode() {
      decodedBlocks++;
      return { channelData: [new Float32Array(30 * 16000)], samplesDecoded: 30 * 16000, sampleRate: 16000, errors: [] };
    }, async flush() { return { samplesDecoded: 0 }; }, free() {} }),
    transcribe: async () => { calls++; return { words: [{ text: 'next', start: 3, end: 4 }], metrics: { inferenceMs: 1, wasmLinearMemoryPeakBytes: 100 } }; },
    onPiece: piece => { part = piece; },
  });
  assert.equal(decodedBlocks, 3);
  assert.equal(calls, 1);
  assert.equal(part.index, 2);
  assert.equal(part.words[0].start, 59);
  assert.equal(summary.durationSeconds, 90);
});
