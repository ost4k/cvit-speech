import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { AdaptiveDecode, inspectWav, validateWords, segmentsFromWords, exportResult, timestamp } from '../app/core.mjs';

const bytes = await readFile(new URL('./fixtures/en.wav', import.meta.url));
const wav = () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

test('WAV preflight bounds decoded size before native decoding', () => {
  const info = inspectWav(wav());
  assert.equal(info.channels, 1);
  assert.equal(info.rate, 22050);
  assert.ok(info.duration > 3 && info.duration < 30);
  assert.throws(() => inspectWav(new ArrayBuffer(34 * 1024 * 1024)), /32 MiB/);
  assert.throws(() => inspectWav(new ArrayBuffer(44)), /RIFF/);
  const truncated = wav().slice(0, -2);
  assert.throws(() => inspectWav(truncated), /RIFF/);
});

test('hostile WAV headers cannot claim an unbounded decoded recording', () => {
  const malformed = wav();
  const view = new DataView(malformed);
  view.setUint32(24, 1, true);
  assert.throws(() => inspectWav(malformed), /8–48/);
  const hugeDuration = wav();
  new DataView(hugeDuration).setUint32(40, 0xffffffff, true);
  assert.throws(() => inspectWav(hugeDuration), /invalid chunk size/);
});

test('upstream timestamps are validated and exported without changing word times', () => {
  const words = validateWords([{ text: 'Hello.', start: .52, end: 1.02 }, { text: 'Вітаю.', start: 1.5, end: 2 }], 3);
  const result = { words, segments: segmentsFromWords(words) };
  assert.deepEqual(JSON.parse(exportResult(result, 'json')).words, words);
  assert.match(exportResult(result, 'srt'), /00:00:00,520 --> 00:00:01,020/);
  assert.match(exportResult(result, 'vtt'), /^WEBVTT\n\n1\n00:00:00.520/);
  assert.match(exportResult(result, 'txt'), /Вітаю/);
  assert.equal(timestamp(59.9996), '00:01:00.000');
  assert.throws(() => validateWords([{ text: 'x', start: 1, end: .5 }], 3), /timestamps/);
  assert.throws(() => validateWords([{ text: 'x', start: 0, end: NaN }], 3), /timestamps/);
  assert.throws(() => exportResult(result, 'html'), /Unknown/);
});

test('caption exports do not turn model text into extra timing directives', () => {
  const result = { segments: [{ start: 0, end: 1, text: 'a --> b\n\n2' }] };
  assert.equal(exportResult(result, 'srt').split('-->').length, 2);
  assert.match(exportResult(result, 'srt'), /a → b 2/);
});

test('automatic decoding sheds load faster than it restores quality', () => {
  const profile = new AdaptiveDecode();
  const settings = () => [profile.fileBeam, profile.liveBeam, profile.lowCpu];
  assert.deepEqual(settings(), [4, 4, false]);
  profile.observe(0.2, 300);
  assert.deepEqual(settings(), [4, 4, false]);
  profile.observe(0.8, 710);
  assert.deepEqual(settings(), [2, 4, true]);
  profile.observe(0.1, 20, 1.3);
  assert.deepEqual(settings(), [1, 1, true]);
  profile.observe(11, 2000);
  assert.deepEqual(settings(), [1, 1, true]);
  profile.observe(1, 500);
  profile.observe(1, 100);
  assert.deepEqual(settings(), [1, 1, true]);
  profile.observe(11, 1800);
  assert.deepEqual(settings(), [2, 4, true]);
  profile.observe(12, 2500);
  assert.deepEqual(settings(), [4, 4, false]);
});

test('manual decoder modes stay fixed under load', () => {
  for (const [mode, beam] of [['quality', 4], ['balanced', 2], ['fast', 1]]) {
    const profile = new AdaptiveDecode(mode);
    profile.observe(1, 2100, 1.5);
    profile.observe(15, 100);
    assert.equal(profile.fileBeam, beam);
  }
  assert.throws(() => new AdaptiveDecode('unknown'), RangeError);
});
