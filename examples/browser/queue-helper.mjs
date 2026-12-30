import { SpeechClient } from './speech-client.mjs';
import { MODEL } from './model-manifest.mjs';

const status = document.querySelector('#status');
const start = document.querySelector('#start');
const stop = document.querySelector('#stop');
let generation = 0;
let client;
let heartbeat;
const executor = `browser-${crypto.randomUUID()}`;
export const state = { running: false, completed: 0, error: null, task: null,
  resources: { logicalCpusHint: navigator.hardwareConcurrency ?? null,
    deviceMemoryGiBHint: navigator.deviceMemory ?? null, availableMemoryBytes: null } };

async function request(route, body, binary = false) {
  const response = await fetch(route, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    credentials: 'omit', body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`The queue returned HTTP ${response.status}`);
  return binary ? response.arrayBuffer() : response.json();
}

export function halt() {
  generation++;
  state.running = false;
  state.task = null;
  clearInterval(heartbeat);
  client?.cancel();
  start.disabled = false;
  stop.disabled = true;
  status.textContent = `Stopped. Chunks accepted: ${state.completed}.`;
}

export async function begin() {
  if (state.running) return;
  const epoch = ++generation;
  state.running = true;
  state.error = null;
  start.disabled = true;
  stop.disabled = false;
  client = new SpeechClient();
  status.textContent = 'Loading the model…';
  try {
    await client.load();
    while (epoch === generation) {
      const { task } = await request('/api/claim', { executor });
      if (epoch !== generation) break;
      if (!task) {
        const response = await fetch('/api/status', { credentials: 'omit' });
        const queue = await response.json();
        if (queue.done === queue.total) break;
        await new Promise(resolve => setTimeout(resolve, 500));
        continue;
      }
      if (task.revision !== MODEL.revision || task.beam !== 4) throw new Error('Incompatible model version.');
      state.task = task.id;
      const lease = { id: task.id, token: task.token };
      let lost = false;
      const taskHeartbeat = setInterval(() => {
        request('/api/renew', lease).catch(() => { lost = true; });
      }, task.leaseSeconds * 1000 / 3);
      heartbeat = taskHeartbeat;
      try {
        const buffer = await request('/api/audio', lease, true);
        if (buffer.byteLength !== Math.round(task.duration * 16000) * 4 || buffer.byteLength > 120 * 16000 * 4) {
          throw new Error('Invalid chunk size.');
        }
        const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buffer))].map(x => x.toString(16).padStart(2, '0')).join('');
        if (hash !== task.sha256) throw new Error('The chunk checksum does not match.');
        if (epoch !== generation) break;
        status.textContent = `Transcribing chunk ${task.id}. Accepted: ${state.completed}.`;
        const result = await client.transcribe(new Float32Array(buffer), task.language);
        if (epoch !== generation || lost) break;
        await request('/api/complete', { ...lease, result: {
          revision: result.revision, words: result.words, inferenceMs: result.metrics.inferenceMs,
        } });
        if (epoch === generation) state.completed++;
      } finally {
        clearInterval(taskHeartbeat);
        if (epoch === generation) state.task = null;
      }
    }
  } catch (error) {
    if (epoch === generation) state.error = error.message;
  } finally {
    if (epoch === generation) {
      const error = state.error;
      halt();
      if (error) status.textContent = error;
      else status.textContent = `Done. Chunks accepted: ${state.completed}.`;
    }
  }
}

start.addEventListener('click', begin);
stop.addEventListener('click', halt);
