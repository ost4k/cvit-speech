// Private inputs stay on this machine. Only numeric progress/metrics are printed.
import { open, stat, readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { resolve, dirname, basename } from 'node:path';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { OggOpusDecoder } from '../examples/audiobook/decoder.mjs';
import { runAudiobook, appendBookPiece, parseChapters, bookRules } from '../app/audiobook.mjs';
import { textFromWords, exportResult, segmentsFromWords } from '../app/core.mjs';
import { MODEL } from '../app/model-manifest.mjs';

const assets = resolve('.local/artifacts/demo/assets');
const wasmName = 'cvit-speech.wasm';
const { instance } = await WebAssembly.instantiate(await readFile(resolve(assets, wasmName)), { env: { now: () => 0 } });
const rules = bookRules(instance.exports);

const args = process.argv.slice(2);
const option = (name, fallback) => args.includes(name) ? args[args.indexOf(name) + 1] : fallback;
const source = option('--audio');
if (!source) throw new Error('Provide --audio with the explicitly approved local Ogg Opus file');
const chapterPath = option('--chapters');
const output = resolve(option('--output', '.local/reports/private/audiobook-result.json'));
const chapters = chapterPath ? parseChapters(await readFile(chapterPath, 'utf8')) : [];
const hash = createHash('sha256');
for await (const block of createReadStream(source, { highWaterMark: 131072 })) hash.update(block);
const sourceSha256 = hash.digest('hex');
const resumePath = option('--resume');
const previous = resumePath ? JSON.parse(await readFile(resumePath, 'utf8')) : undefined;
if (previous && (previous.sourceSha256 !== sourceSha256 || previous.complete || previous.mode !== 'audiobook')) throw new Error('Checkpoint source hash differs, is absent, or checkpoint is not partial');
const resumeAtPart = previous ? Math.max(0, previous.parts - 2) : 0;
const resumeStart = resumeAtPart * (rules.windowSeconds - rules.overlapSeconds);
const resumeUntil = resumeAtPart ? resumeStart + rules.overlapSeconds / 2 : 0;
const priorInferenceMs = previous?.metrics.inferenceMs ?? 0;
const priorDecodeMs = previous?.metrics.decodeMs ?? 0;
const priorWasmPeak = previous?.metrics.wasmLinearMemoryPeakBytes ?? 0;
const handle = await open(source, 'r');
const fileSize = (await stat(source)).size;
let largestRead = 0;
const file = { size: fileSize, slice(start, end = fileSize) {
  const length = Math.max(0, Math.min(end, fileSize) - start);
  if (length > 131072) throw new Error('Full-file read was attempted');
  return { async arrayBuffer() {
    largestRead = Math.max(largestRead, length);
    const buffer = new Uint8Array(length);
    const { bytesRead } = await handle.read(buffer, 0, length, start);
    if (bytesRead !== length) throw new Error('Unexpected end of input');
    return buffer.buffer;
  } };
} };
globalThis.self = globalThis;
let reply;
globalThis.postMessage = message => { if (['error', 'result'].includes(message.type)) reply = message; };
globalThis.fetch = async url => {
  const name = basename(new URL(url).pathname);
  if (name !== wasmName && !Object.hasOwn(MODEL.files, name)) throw new Error('External fetch prohibited in local benchmark');
  return new Response(await readFile(resolve(assets, name)));
};
await import('../.local/artifacts/demo/speech-worker.mjs');
async function call(type, payload = {}) {
  reply = undefined;
  await self.onmessage({ data: { id: 1, type, ...payload } });
  if (reply?.type === 'error') throw new Error(reply.message);
  return reply.result;
}
await call('load');
let result = previous;
if (result) {
  result.words = result.words.filter(w => w.start < resumeUntil);
  result.segments = segmentsFromWords(result.words).map(s => ({ ...s, chapter: chapters.find(c => s.start >= c.start && s.start < c.end)?.title ?? null }));
  result.parts = resumeAtPart;
  result.processedUntilSeconds = resumeUntil;
  result.complete = false;
  delete result.text;
}
const memory = [];
await mkdir(dirname(output), { recursive: true });
async function checkpoint() {
  await writeFile(output + '.tmp', JSON.stringify(result));
  await rename(output + '.tmp', output);
}
try {
  const summary = await runAudiobook(file, {
    rules,
    language: 'uk',
    resumeAtPart,
    createDecoder: () => new OggOpusDecoder({ sampleRate: 16000, speechQualityEnhancement: 'none' }),
    transcribe: (pcm, language) => call('transcribe', { pcm, language }),
    onInfo: info => console.log(JSON.stringify({ durationSeconds: info.durationSeconds, encodedBytes: info.encodedBytes, channels: info.channels, chapters: chapters.length })),
    onPiece: async piece => {
      result = appendBookPiece(result, piece, chapters);
      result.sourceSha256 = sourceSha256;
      result.sourceBytes = fileSize;
      const used = process.memoryUsage();
      memory.push({ seconds: piece.processedUntilSeconds, rss: used.rss, arrayBuffers: used.arrayBuffers, heapUsed: used.heapUsed });
      if (piece.index % 10 === 0) {
        await checkpoint();
        console.log(JSON.stringify({ part: piece.index, processedSeconds: Math.round(piece.processedUntilSeconds), percent: Math.round(piece.processedUntilSeconds / piece.durationSeconds * 100), words: result.words.length, rssMiB: Math.round(used.rss / 1048576) }));
      }
    },
  });
  Object.assign(result, summary, { text: textFromWords(result.words), recovered: Boolean(previous) });
  if (previous) {
    result.metrics = { ...summary.metrics, inferenceMs: priorInferenceMs + summary.metrics.inferenceMs, decodeMs: priorDecodeMs + summary.metrics.decodeMs,
      wasmLinearMemoryPeakBytes: Math.max(priorWasmPeak, summary.metrics.wasmLinearMemoryPeakBytes), endToEndMs: null,
      realTimeFactor: (priorInferenceMs + summary.metrics.inferenceMs) / 1000 / summary.durationSeconds };
    result.recovery = { resumeAtPart, recoveryWallMs: summary.metrics.endToEndMs, recoveryInferenceMs: summary.metrics.inferenceMs, priorMeasuredInferenceMs: priorInferenceMs,
      note: 'Combined successful-window timings include reprocessed overlap/windows; failed-window time is not included. Not a single uninterrupted benchmark.' };
  }
  await checkpoint();
  for (const format of ['txt', 'srt', 'vtt']) await writeFile(output.replace(/\.json$/, `.${format}`), exportResult(result, format));
  const metrics = { ...summary, metrics: result.metrics, recovered: result.recovered, recovery: result.recovery, words: result.words.length, segments: result.segments.length, chapters: chapters.length, largestInputReadBytes: largestRead,
    sampledPeakRssBytes: Math.max(...memory.map(m => m.rss)), memory,
    caveat: 'Real decoder and ASR, sequential production audiobook pipeline in Node. RSS sampled after windows; browser/OS file-picker coverage is separate. No audio or transcript in stdout.' };
  await writeFile(resolve('.local/reports/audiobook-benchmark.json'), JSON.stringify(metrics, null, 2) + '\n');
  console.log(JSON.stringify({ complete: true, recovered: result.recovered, durationSeconds: summary.durationSeconds, parts: summary.parts, words: result.words.length,
    measuredInferenceSeconds: result.metrics.inferenceMs / 1000, currentRunWallSeconds: summary.metrics.endToEndMs / 1000,
    peakRssMiB: Math.round(metrics.sampledPeakRssBytes / 1048576), largestReadBytes: largestRead }));
} catch (error) {
  if (result) { result.complete = false; await checkpoint(); }
  throw error;
} finally { await handle.close(); }
