// Keep private transcripts in the queue directory. Print only numeric checks.
import { readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateWords, segmentsFromWords, textFromWords, exportResult } from '../app/core.mjs';
import { parseChapters } from '../app/audiobook.mjs';

const args = process.argv.slice(2);
const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
if (!option('--directory')) throw new Error('--directory is required');
const directory = resolve(option('--directory'));

async function readQueueObject(filename, action) {
  try {
    return JSON.parse(await readFile(resolve(directory, filename), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const executable = new URL(
    `../.local/artifacts/native/target/release/speech-executor${process.platform === 'win32' ? '.exe' : ''}`,
    import.meta.url,
  );
  const child = spawn(fileURLToPath(executable), [action, '--directory', directory], {
    stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true,
  });
  const [json, [code]] = await Promise.all([(async () => {
    let output = '';
    for await (const chunk of child.stdout.setEncoding('utf8')) output += chunk;
    return output;
  })(), once(child, 'close')]);
  if (code !== 0) throw new Error('Could not read the SQLite queue.');
  return JSON.parse(json);
}

const raw = await readQueueObject('result.json', 'queue-result');
const input = await readQueueObject('input.json', 'queue-input');
const chapters = option('--chapters') ? parseChapters(await readFile(option('--chapters'), 'utf8')) : [];
const words = validateWords(raw.words, input.durationSeconds);
const complete = raw.status.done === raw.status.total;
const result = { mode: 'audiobook', schemaVersion: 1, engine: 'tinyasr', revision: input.revision,
  durationSeconds: input.durationSeconds, complete, sourceSha256: input.sourceSha256,
  words, text: textFromWords(words), chapters,
  segments: segmentsFromWords(words).map(s => ({ ...s,
    chapter: chapters.find(c => s.start >= c.start && s.start < c.end)?.title ?? null })),
  qualification: 'Local native queue run. Accuracy requires reference transcription; device and deployment coverage are separate.' };
for (const format of ['json', 'txt', 'srt', 'vtt']) {
  await writeFile(resolve(directory, `transcript.${format}`), exportResult(result, format));
}
const check = { complete, parts: raw.status.total, words: words.length,
  segments: result.segments.length, chapters: chapters.length,
  firstWordStart: words[0]?.start ?? null, lastWordEnd: words.at(-1)?.end ?? null,
  timestampsValidated: true, formats: ['json', 'txt', 'srt', 'vtt'] };
await writeFile(resolve('.local/reports/queue-result-check.json'), JSON.stringify(check, null, 2));
console.log(JSON.stringify(check));
