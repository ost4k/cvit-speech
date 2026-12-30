import { createLocalSpeech } from './local-speech.mjs';

const button = document.querySelector('#toggle');
const language = document.querySelector('#language');
const status = document.querySelector('#status');
const committed = document.querySelector('#committed');
const partial = document.querySelector('#partial');
const speech = createLocalSpeech({
  onProgress({ phase, percent }) {
    if (phase === 'download') status.textContent = `Loading model ${percent}%`;
  },
});
let active;

function reset(message) {
  active = undefined;
  partial.textContent = '';
  status.textContent = message;
  button.textContent = 'Start';
  language.disabled = button.disabled = false;
}

async function finish(job) {
  if (active !== job || job.finishing) return;
  if (!job.session) { job.controller.abort(); reset('Cancelled'); return; }
  job.finishing = button.disabled = true;
  status.textContent = 'Finishing…';
  try {
    const result = await job.session.stop();
    if (active !== job) return;
    committed.textContent = job.prefix + result.text;
    reset(result.complete ? 'Finished' : 'Interrupted. Check the last words.');
  } catch (error) { if (active === job) reset(error.message); }
}

button.onclick = async () => {
  if (active) return finish(active);
  const job = active = { prefix: '', controller: new AbortController() };
  language.disabled = true;
  button.textContent = 'Cancel';
  status.textContent = 'Preparing microphone…';
  try {
    job.session = await speech.startLive({
      language: language.value,
      signal: job.controller.signal,
      onSegment({ text }) {
        if (text) job.prefix += text + ' ';
        committed.textContent = job.prefix;
        partial.textContent = '';
      },
      onPartial({ text, committedText }) {
        committed.textContent = job.prefix + committedText;
        partial.textContent = text.slice(committedText.length);
      },
      onLimit() { void finish(job); },
      onError(error) {
        if (active !== job) return;
        job.controller.abort();
        reset(error.message);
      },
    });
    if (active !== job) return job.session.cancel();
    button.textContent = 'Stop';
    status.textContent = 'Listening';
  } catch (error) { if (active === job) reset(error.message); }
};
window.addEventListener('pagehide', () => {
  active?.controller.abort();
  speech.dispose();
  reset('Ready');
});
