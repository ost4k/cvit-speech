// Verify exported private results locally; never print transcript content.
import assert from 'node:assert/strict';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { validateWords } from '../app/core.mjs';
const path = process.argv[2] ?? '.local/reports/private/audiobook-result.json';
const result = JSON.parse(await readFile(path, 'utf8'));
assert.equal(result.schemaVersion, 1);
assert.equal(result.mode, 'audiobook');
assert.equal(result.complete, true);
assert.equal(result.processedUntilSeconds, result.durationSeconds);
validateWords(result.words, result.durationSeconds);
assert.ok(result.words.length > 0);
assert.ok(result.words.at(-1).end <= result.durationSeconds + .5);
assert.ok(result.metrics.pcmWindowBytes <= 60 * 16000 * 4);
const txt = await readFile(path.replace(/\.json$/, '.txt'), 'utf8');
const srt = await readFile(path.replace(/\.json$/, '.srt'), 'utf8');
const vtt = await readFile(path.replace(/\.json$/, '.vtt'), 'utf8');
assert.ok(vtt.startsWith('WEBVTT\n'));
assert.equal((srt.match(/ --> /g) ?? []).length, result.segments.length);
for (const chapter of result.chapters) assert.ok(txt.includes(chapter.title));
const chapterSegmentCounts = result.chapters.map(c => result.segments.filter(s => s.chapter === c.title).length);
const report = { passed: true, durationSeconds: result.durationSeconds, parts: result.parts, words: result.words.length, segments: result.segments.length,
  chapters: result.chapters.length, chapterSegmentCounts, firstWordSeconds: result.words[0].start, lastWordSeconds: result.words.at(-1).end,
  recovered: Boolean(result.recovered), metrics: result.metrics, recovery: result.recovery,
  exportBytes: Object.fromEntries(await Promise.all(['json', 'txt', 'srt', 'vtt'].map(async ext => [ext, (await stat(path.replace(/\.json$/, `.${ext}`))).size]))),
  caveat: 'Counts, ordering and export structure verified; transcription/word-alignment accuracy is not measured against a full-text ground truth.' };
await writeFile('.local/reports/audiobook-result-check.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report));
