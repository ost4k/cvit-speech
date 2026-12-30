import { SpeechClient } from './speech-client.mjs';
import { decodeLocalFile } from './audio.mjs';
import { exportResult, segmentsFromWords, timestamp } from './core.mjs';
import { LiveDictation } from './live-dictation.mjs';
import { appendBookPiece, parseChapters } from './audiobook.mjs';

const $ = id => document.getElementById(id);
let ready = false, busy = false, result, generation = 0, selectedFile, liveJob, bookJob;
let source = 'file', backend = 'browser', serverSlots = 0, failure = false, shortDuration = 0, streamFile = false;
const exports = [...document.querySelectorAll('[data-format]')];
const samples = [...document.querySelectorAll('[data-sample]')];
const client = new SpeechClient(data => {
  if (bookJob && bookJob.epoch === generation) {
    if (data.bookInfo) {
      if (bookJob.chapters.some(c => c.end > data.bookInfo.durationSeconds + .1)) throw new Error('The TXT file contains a chapter that extends past the end of the audio.');
      bookJob.info = data.bookInfo;
      $('book-status').textContent = `Duration: ${timestamp(data.bookInfo.durationSeconds)}. Chapters from TXT: ${bookJob.chapters.length}.`;
    }
    if (data.bookPiece) {
      result = appendBookPiece(result, data.bookPiece, bookJob.chapters);
      result.languageRequested = $('language').value;
      showSegments(result.segments.slice(-20));
      $('metrics').textContent = bookMetrics(result);
      const chapter = bookJob.chapters.find(c => result.processedUntilSeconds >= c.start && result.processedUntilSeconds < c.end);
      $('book-status').textContent = `Processed ${timestamp(result.processedUntilSeconds)} of ${timestamp(result.durationSeconds)}. Parts: ${result.parts}. Words: ${result.words.length}. ${chapter?.title ?? ''}`;
      controls();
    }
    $('status').textContent = bookJob.paused ? 'Paused. You can export the completed portion.' : 'The audiobook is being processed locally. You can export the completed portion.';
    if (Number.isFinite(data.fraction)) $('progress').value = data.fraction;
    return;
  }
  $('status').textContent = data.phase;
  if (Number.isFinite(data.fraction)) {
    $('progress').value = data.fraction;
    if (shortDuration) $('worker-summary').textContent =
      `Processed ${displayTime(shortDuration * data.fraction)} of ${displayTime(shortDuration)} · 1 worker`;
  }
  else $('progress').removeAttribute('value');
});

function displayTime(seconds) {
  const value = Math.max(0, Math.floor(seconds));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
}

function controls() {
  $('load').disabled = busy || ready;
  $('run').disabled = busy || !selectedFile;
  $('cancel').disabled = !busy;
  $('file').disabled = busy;
  $('language').disabled = busy;
  $('forget').disabled = busy;
  $('mic-start').disabled = busy;
  $('mic-stop').disabled = !liveJob || liveJob.stopping || liveJob.starting;
  $('chapters').disabled = busy;
  $('book-pause').disabled = !bookJob;
  for (const button of samples) button.disabled = busy;
  for (const button of exports) button.disabled = !result || busy && !bookJob;
  const fileMode = source === 'file';
  const native = fileMode && backend === 'server';
  $('run').hidden = !fileMode;
  $('mic-start').hidden = fileMode || Boolean(liveJob);
  $('mic-stop').hidden = fileMode || !liveJob;
  $('book-pause').hidden = !bookJob;
  $('cancel').hidden = !busy || native;
  $('source-switch').disabled = busy;
  $('backend-switch').disabled = busy || !fileMode;
  $('effort').disabled = busy;
  $('server-options').hidden = !native;
  $('browser-options').hidden = !fileMode || native || !streamFile;
  $('location-hint').textContent = native
    ? 'The browser sends the audio to the local server on this computer.'
    : !fileMode ? 'Dictation runs in the browser and requires microphone access.'
    : `Audio stays in the browser. ${ready ? 'The model is ready.' : 'The first run requires the model (about 36 MB).'}`;
  $('file-help').textContent = native ? 'WAV, OGG, or OPUS up to 512 MiB and 3 hours.'
    : 'WAV up to 2 minutes and 32 MiB. OGG and OPUS are processed in parts.';
  $('selected-file').hidden = !selectedFile;
  const labels = { idle: 'Waiting for a source', ready: 'Source ready', running: 'Processing', done: 'Done', error: 'Error' };
  const state = busy ? 'running' : failure ? 'error' : result ? 'done' : selectedFile || !fileMode ? 'ready' : 'idle';
  $('state').dataset.state = state;
  $('state').textContent = labels[state];
  updateResultVisibility();
}

function updateResultVisibility() {
  const visible = Boolean(result || liveJob && $('transcript').textContent !== 'The result will appear here.');
  const lines = Boolean($('transcript-lines').firstElementChild);
  $('empty').hidden = visible;
  $('transcript').hidden = !visible || lines;
  $('transcript-lines').hidden = !visible || !lines;
}

function showSegments(segments) {
  $('transcript').textContent = 'No speech detected.';
  $('transcript-lines').replaceChildren(...segments.map(segment => {
    const line = document.createElement('li');
    const time = document.createElement('time');
    const text = document.createElement('p');
    time.textContent = displayTime(segment.start);
    time.dateTime = `PT${segment.start.toFixed(3)}S`;
    time.title = `${timestamp(segment.start)} – ${timestamp(segment.end)}`;
    text.textContent = segment.text;
    line.append(time, text);
    return line;
  }));
  updateResultVisibility();
}

function clearResult() {
  result = undefined;
  failure = false;
  shortDuration = 0;
  $('transcript').textContent = 'The result will appear here.';
  $('transcript-lines').replaceChildren();
  $('metrics').textContent = 'No measurements yet.';
  $('progress').value = 0;
  $('book-status').textContent = '';
  $('worker-summary').textContent = '';
  $('parts').replaceChildren();
  $('workers').replaceChildren();
  updateResultVisibility();
}

function showResult(output) {
  result = output;
  showSegments(output.segments);
  $('metrics').textContent = output.mode === 'audiobook' ? bookMetrics(output) : `Audio: ${output.durationSeconds.toFixed(2)} s\nTranscription: ${(output.metrics.inferenceMs / 1000).toFixed(2)} s\nRTF: ${output.metrics.realTimeFactor.toFixed(3)}\nPeak WASM allocation: ${(output.metrics.wasmLinearMemoryPeakBytes / 1048576).toFixed(1)} MiB\n` +
    (output.mode === 'live' ? `First interim transcript: ${output.metrics.firstPartialMs === null ? 'None' : (output.metrics.firstPartialMs / 1000).toFixed(2) + ' s'}\nPeak queued PCM: ${(output.metrics.pendingPcmPeakBytes / 1024).toFixed(1)} KiB\n` : `Audio preparation: ${output.metrics.decodeMs.toFixed(0)} ms\nLongest UI timer delay: ${output.metrics.mainThreadMaxTimerDelayMs.toFixed(0)} ms\n`) +
    'Total browser RAM usage is unavailable through this interface.';
  $('status').textContent = output.words.length ? 'Done. Review the transcript and timestamps before using them.' : 'Done. No speech detected.';
  $('progress').value = 1;
  if (shortDuration) $('worker-summary').textContent =
    `Processed ${displayTime(shortDuration)} of ${displayTime(shortDuration)} · 1 worker`;
}

function bookMetrics(output) {
  return `Processed: ${timestamp(output.processedUntilSeconds)} / ${timestamp(output.durationSeconds)}\nASR: ${(output.metrics.inferenceMs / 1000).toFixed(1)} s\nRTF: ${output.metrics.realTimeFactor.toFixed(3)}\nParts: ${output.parts}. Words: ${output.words.length}\nASR WASM: ${(output.metrics.wasmLinearMemoryPeakBytes / 1048576).toFixed(1)} MiB\nPCM window: ${(output.metrics.pcmWindowBytes / 1048576).toFixed(2)} MiB\nPeak decoder output: ${(output.metrics.decoderOutputPeakBytes / 1048576).toFixed(2)} MiB\nRead size: ${output.metrics.inputReadBytes / 1024} KiB per read\nTotal browser RAM usage was not measured. The decoder uses additional memory.`;
}

$('load').onclick = async () => {
  const epoch = ++generation;
  busy = true;
  controls();
  try {
    const metrics = await client.load();
    if (epoch !== generation) return;
    ready = true;
    $('model-status').textContent = `Model ready in ${(metrics.totalMs / 1000).toFixed(2)} s. Cached files: ${metrics.cacheHits}/${metrics.assetCount}.`;
    $('status').textContent = 'The model is ready.';
  } catch (error) {
    if (epoch !== generation) return;
    client.cancel();
    failure = true;
    $('status').textContent = error.message;
  } finally { if (epoch === generation) { busy = false; $('progress').value = 0; controls(); } }
};

async function audioContainer(file) {
  if (!file) return '';
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const tag = (offset, end) => String.fromCharCode(...header.subarray(offset, end));
  if (tag(0, 4) === 'OggS') return 'ogg';
  if (tag(0, 4) === 'RIFF' && tag(8, 12) === 'WAVE') return 'wav';
  return '';
}

$('file').onchange = async () => {
  const file = $('file').files[0];
  selectedFile = undefined;
  streamFile = false;
  clearResult();
  controls();
  let container;
  try { container = await audioContainer(file); }
  catch { container = ''; }
  if ($('file').files[0] !== file || source !== 'file') return;
  if (file && !container) {
    $('file').value = '';
    failure = true;
    $('status').textContent = 'Could not read the container. Choose a WAV or Ogg Opus file.';
    controls();
    return;
  }
  selectedFile = file;
  streamFile = container === 'ogg';
  $('selected-file').textContent = selectedFile?.name ?? '';
  $('chapters').value = '';
  $('status').textContent = selectedFile ? 'The file is ready to transcribe.' : 'Choose a file or a sample.';
  clearResult(); controls();
};
for (const button of samples) button.onclick = async () => {
  const epoch = ++generation;
  busy = true;
  controls();
  try {
    const name = button.dataset.sample;
    const response = await fetch(`./samples/human-${name}.wav`, { credentials: 'omit' });
    if (!response.ok) throw new Error('The sample recording is unavailable.');
    const bytes = await response.arrayBuffer();
    if (epoch !== generation) return;
    selectedFile = new File([bytes], `FLEURS-${name}.wav`, { type: 'audio/wav' });
    streamFile = false;
    $('chapters').value = '';
    $('file').value = '';
    $('language').value = name === 'mixed' ? 'uk,en' : name;
    $('selected-file').textContent = `Sample recording · ${button.textContent.trim()}`;
    button.closest('details').open = false;
    clearResult();
    $('status').textContent = 'The sample is ready to transcribe.';
  } catch (error) { if (epoch === generation) { failure = true; $('status').textContent = error.message; } }
  finally { if (epoch === generation) { busy = false; controls(); } }
};
$('language').onchange = () => {
  clearResult();
  $('status').textContent = source === 'live'
    ? 'Start dictation when you are ready.'
    : selectedFile ? 'The file is ready to transcribe.' : 'Choose a file or a sample.';
  controls();
};
$('chapters').onchange = () => { $('book-status').textContent = 'The TXT file will be read locally when transcription starts.'; };
$('book-pause').onclick = async () => {
  const job = bookJob;
  if (!job) return;
  $('book-pause').disabled = true;
  $('status').textContent = job.paused ? 'Resuming…' : 'Pausing after the current transcription window…';
  try {
    const state = await client.pauseBook(!job.paused);
    if (job.epoch !== generation || bookJob !== job) return;
    job.paused = state.paused;
    $('book-pause').textContent = state.paused ? 'Resume audiobook' : 'Pause audiobook';
    $('status').textContent = state.paused ? 'Paused. You can export the completed portion.' : 'The audiobook is being processed locally.';
  } catch (error) { if (job.epoch === generation && bookJob === job) $('status').textContent = error.message; }
  finally { if (job.epoch === generation) controls(); }
};

async function runBrowserFile() {
  const epoch = ++generation;
  busy = true;
  clearResult();
  controls();
  const start = performance.now();
  let previous = start, maxDelay = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    maxDelay = Math.max(maxDelay, now - previous - 100);
    previous = now;
  }, 100);
  try {
    if (streamFile) {
      const chapterFile = $('chapters').files[0];
      if (chapterFile?.size > 1024 * 1024) throw new Error('The chapter TXT file must be 1 MiB or smaller.');
      const chapters = chapterFile ? parseChapters(await chapterFile.text()) : [];
      if (epoch !== generation) return;
      bookJob = { epoch, chapters, paused: false };
      $('book-pause').textContent = 'Pause audiobook';
      controls();
      $('status').textContent = 'Preparing the streaming Opus decoder…';
      const summary = await client.transcribeBook(selectedFile, $('language').value);
      if (epoch !== generation) return;
      if (!result) result = { schemaVersion: 1, words: [], segments: [], chapters };
      if (summary.parts !== result.parts) throw new Error('Some audiobook parts are missing. Export the completed portion as a partial result.');
      Object.assign(result, summary);
      showResult(result);
      $('book-status').textContent = `Completed: ${timestamp(summary.durationSeconds)}. Chapters: ${chapters.length}. Words: ${result.words.length}.`;
      return;
    }
    $('status').textContent = 'Reading the local WAV file…';
    const decodeStart = performance.now();
    const audio = await decodeLocalFile(selectedFile);
    if (epoch !== generation) return;
    shortDuration = audio.duration;
    $('worker-summary').textContent = `Duration ${displayTime(shortDuration)} · 1 worker`;
    const decodeMs = performance.now() - decodeStart;
    $('status').textContent = 'Transcribing…';
    const output = await client.transcribe(audio.pcm, $('language').value);
    if (epoch !== generation) return;
    output.metrics.decodeMs = decodeMs;
    output.metrics.endToEndMs = performance.now() - start;
    output.metrics.mainThreadMaxTimerDelayMs = Math.max(maxDelay, performance.now() - previous - 100, 0);
    showResult(output);
  } catch (error) {
    if (epoch !== generation) return;
    failure = true;
    if (bookJob && error.name === 'AbortError') { ready = false; $('model-status').textContent = 'Model unloaded. Load it again before starting a new run.'; }
    $('status').textContent = !streamFile && serverSlots && /120 seconds|32 MiB/u.test(error.message)
      ? `${error.message} For a longer WAV file, choose “On the server”.`
      : error.message;
  } finally {
    clearInterval(timer);
    if (epoch === generation) { bookJob = undefined; busy = false; controls(); }
  }
}

$('cancel').onclick = () => {
  const retainBook = Boolean(bookJob && result);
  bookJob = undefined;
  generation++;
  liveJob?.dictation.cancel();
  liveJob = undefined;
  client.cancel();
  ready = false;
  busy = false;
  if (!retainBook) clearResult();
  $('model-status').textContent = 'Model unloaded. The model files are still cached.';
  $('status').textContent = retainBook ? 'Canceled. You can export the completed portion with timestamps. Load the model to start a new run.' : 'Canceled. Load the model to start a new run.';
  controls();
};

function liveError(job, error) {
  if (job.epoch !== generation) return;
  generation++;
  job.dictation.cancel();
  client.cancel();
  ready = false;
  busy = false;
  liveJob = undefined;
  failure = true;
  $('status').textContent = error.name === 'NotAllowedError' ? 'Microphone access was not granted. Allow access in this site’s settings and try again.' : error.message;
  $('model-status').textContent = 'Load the model before trying again.';
  controls();
}

async function finishLive(message) {
  const job = liveJob;
  if (!job || job.stopping) return;
  job.stopping = true;
  $('status').textContent = 'Microphone stopped. Refining the transcript…';
  controls();
  try {
    const output = await job.dictation.stop();
    if (job.epoch !== generation) return;
    showResult(output);
    if (message) $('status').textContent = `${message} ${$('status').textContent}`;
  } catch (error) { liveError(job, error); }
  finally { if (job.epoch === generation) { liveJob = undefined; busy = false; controls(); } }
}

async function startLive(audioContext) {
  const job = { epoch: ++generation, starting: true, stopping: false };
  job.dictation = new LiveDictation(client, {
    audioContext,
    onPartial: update => {
      if (job.epoch !== generation || job.stopping) return;
      $('transcript').textContent = update.text || 'Waiting for speech…';
      $('metrics').textContent = `Audio received: ${update.seconds.toFixed(1)} s\nQueued audio: ${update.pendingSeconds.toFixed(2)} s\nThe interim transcript is refined after you stop.`;
      $('worker-summary').textContent = `Received ${displayTime(update.seconds)} of audio`;
      updateResultVisibility();
    },
    onLimit: message => { if (job.epoch === generation) finishLive(message); },
    onError: error => liveError(job, error),
  });
  liveJob = job;
  busy = true;
  clearResult();
  controls();
  $('status').textContent = 'Preparing the microphone. Allow access if the browser asks.';
  try {
    await job.dictation.start($('language').value);
    if (job.epoch !== generation || job.stopping) return;
    job.starting = false;
    $('status').textContent = 'Microphone active. The transcript will appear as you speak.';
    controls();
  } catch (error) { liveError(job, error); }
}
$('mic-stop').onclick = () => finishLive();
addEventListener('pagehide', () => { liveJob?.dictation.cancel(); client.cancel(); });

$('forget').onclick = async () => {
  generation++;
  client.cancel();
  ready = false;
  busy = true;
  clearResult();
  $('file').value = '';
  selectedFile = undefined;
  streamFile = false;
  $('selected-file').textContent = 'No file selected.';
  controls();
  try {
    for (const name of await caches.keys()) if (name.startsWith('slovocvit-speech-model-')) await caches.delete(name);
    $('status').textContent = 'The model cache and result were cleared. Downloaded exports remain in your files.';
  } catch { $('status').textContent = 'Memory cleared. Cache storage is unavailable in this browser.'; }
  $('model-status').textContent = 'The model has not been loaded yet.';
  busy = false;
  controls();
};

for (const button of exports) button.onclick = () => {
  if (!result) return;
  const format = button.dataset.format;
  const url = URL.createObjectURL(new Blob([exportResult(result, format)], { type: format === 'json' ? 'application/json' : 'text/plain;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `cvit-speech.${format}`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

function refreshEffort() {
  const effort = $('effort').value;
  const text = {
    eco: 'One worker processes the recording sequentially.',
    auto: `The recording is split into chunks. Depending on the chunk count, up to ${Math.min(serverSlots, 4)} workers run.`,
    max: `Workers are added as chunks finish while tasks and resources are available. The limit on this computer is ${serverSlots}.`,
  };
  $('effort-hint').textContent = text[effort];
}

async function serverRequest(url, options = {}) {
  const response = await fetch(url, { ...options, cache: 'no-store' });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || 'Local server error.');
  return body;
}

function renderServerProgress(data) {
  $('progress').value = data.total ? data.done / data.total : 0;
  if (!data.total) return;
  $('worker-summary').textContent =
    `Processed ${displayTime(data.processedSeconds)} of ${displayTime(data.durationSeconds)} · ${data.done}/${data.total} chunks`;
  const labels = { pending: 'queued', running: 'processing', done: 'done' };
  $('parts').replaceChildren(...data.rows.map((row, index) => {
    const item = document.createElement('li');
    item.textContent = String(index + 1);
    item.dataset.state = row.state;
    item.title = `${displayTime(row.lower)}–${displayTime(row.upper)} · ${labels[row.state]}${row.worker ? ` · Worker ${row.worker.split(' ').at(-1)}` : ''}`;
    item.setAttribute('aria-label', `Chunk ${index + 1}: ${item.title}`);
    return item;
  }));
  const active = new Map(data.rows.filter(row => row.state === 'running').map(row => [row.worker, row.id]));
  const finished = new Set(data.rows.filter(row => row.state === 'done').map(row => row.worker));
  $('workers').replaceChildren(...Array.from({ length: data.workers }, (_, index) => {
    const number = index + 1;
    const name = `Worker ${number}`;
    const item = document.createElement('li');
    const fragment = active.get(name);
    item.dataset.active = Boolean(fragment);
    item.textContent = `Worker ${number} · ${fragment ? `chunk ${fragment}` : data.phase === 'done' || finished.has(name) ? 'finished' : 'waiting'}`;
    return item;
  }));
}

async function runServerFile() {
  clearResult();
  busy = true;
  controls();
  $('status').textContent = 'Uploading the file to the local server…';
  try {
    const { id } = await serverRequest('/trial/run', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Speech-Language': $('language').value,
        'X-Speech-Effort': $('effort').value,
      },
      body: selectedFile,
    });
    while (true) {
      const data = await serverRequest(`/trial/${id}`);
      if (data.phase === 'error') throw new Error(data.error);
      renderServerProgress(data);
      if (data.phase === 'done') {
        result = { schemaVersion: 1, mode: 'server', durationSeconds: data.durationSeconds,
          languageRequested: $('language').value, words: data.words, segments: segmentsFromWords(data.words) };
        showSegments(result.segments);
        $('metrics').textContent = `Workers used: ${data.workers}\nChunks: ${data.total}`;
        $('status').textContent = 'Transcription complete.';
        break;
      }
      $('status').textContent = data.phase === 'preparing' ? 'The server is preparing audio chunks…' : 'The server is transcribing the recording…';
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  } catch (error) {
    failure = true;
    $('status').textContent = error.message;
  } finally {
    busy = false;
    controls();
  }
}

for (const input of document.querySelectorAll('[name=source]')) input.onchange = () => {
  source = input.value;
  const live = source === 'live';
  $('file-fields').inert = live;
  $('live-fields').inert = !live;
  if (live) document.querySelector('[name=backend][value=browser]').checked = true;
  else document.querySelector(`[name=backend][value=${backend}]`).checked = true;
  clearResult();
  $('status').textContent = live ? 'Start dictation when you are ready.' : 'Choose a file or a sample.';
  controls();
};
for (const input of document.querySelectorAll('[name=backend]')) input.onchange = () => {
  backend = input.value;
  clearResult();
  $('status').textContent = selectedFile ? 'The file is ready to transcribe.' : 'Choose a file or a sample.';
  controls();
};
$('effort').onchange = refreshEffort;
$('run').onclick = async () => {
  failure = false;
  if (backend === 'server') return runServerFile();
  if (!ready) await $('load').onclick();
  if (ready) await runBrowserFile();
};
$('mic-start').onclick = async () => {
  failure = false;
  let audioContext;
  try {
    audioContext = new AudioContext({ sampleRate: 16000, latencyHint: 'interactive' });
    // Keep the explicit click's playback activation while the model loads.
    audioContext.resume().catch(() => {});
    if (!ready) await $('load').onclick();
    if (ready) await startLive(audioContext);
    else await audioContext.close();
  } catch (error) {
    if (audioContext && audioContext.state !== 'closed') await audioContext.close();
    failure = true;
    $('status').textContent = error.message;
    controls();
  }
};
serverRequest('/trial/capacity').then(data => {
  serverSlots = data.slots;
  const option = document.querySelector('[name=backend][value=server]');
  option.disabled = !serverSlots;
  if (!serverSlots) option.parentElement.title = 'There are not enough resources for server mode.';
  $('effort').querySelector('[value=auto]').disabled = serverSlots < 2;
  $('effort').querySelector('[value=max]').disabled = serverSlots < 4;
  $('effort').value = serverSlots >= 2 ? 'auto' : 'eco';
  refreshEffort();
}).catch(() => {
  document.querySelector('[name=backend][value=server]').parentElement.title = 'The local server is unavailable.';
});
controls();
