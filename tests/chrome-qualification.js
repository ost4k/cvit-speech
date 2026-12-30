// Run as a function with Chrome DevTools MCP evaluate_script on the task-owned tab only.
async () => {
  if (location.origin !== 'http://127.0.0.1:18765') throw new Error('Wrong test origin');
  if (!document.getElementById('mic-stop').disabled) throw new Error('Refuse to interrupt an active dictation');
  const byId = id => document.getElementById(id);
  const wait = async predicate => {
    const start = performance.now();
    while (!predicate()) {
      if (performance.now() - start > 30000) throw new Error(`Timed out: ${byId('status').textContent}`);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  };
  const original = URL.createObjectURL;
  const click = HTMLAnchorElement.prototype.click;
  const exports = [];
  URL.createObjectURL = blob => { exports.push(blob.text()); return original(blob); };
  HTMLAnchorElement.prototype.click = function () {}; // Capture test exports without downloading copies into the owner's Downloads.
  const runs = [];
  try {
    if (!byId('load').disabled) await byId('load').onclick();
    for (const sample of ['uk', 'en', 'mixed']) {
      document.querySelector(`[data-sample="${sample}"]`).click();
      await wait(() => !byId('file').disabled);
      const resourcesBefore = performance.getEntriesByType('resource').length;
      byId('run').click();
      await wait(() => !document.querySelector('[data-format=json]').disabled);
      const output = {};
      for (const format of ['txt', 'json', 'srt', 'vtt']) {
        document.querySelector(`[data-format="${format}"]`).click();
        output[format] = await exports.at(-1);
      }
      const result = JSON.parse(output.json);
      if (result.words.length < 3) throw new Error(`No words in ${sample}`);
      if (sample !== 'en' && !/[А-Яа-яІіЇїЄє]/u.test(result.text)) throw new Error('Missing Ukrainian');
      if (sample !== 'uk' && !/[A-Za-z]/.test(result.text)) throw new Error('Missing English');
      if (!output.vtt.startsWith('WEBVTT') || !output.srt.includes(' --> ') || !output.txt.includes('[')) throw new Error('Export failed');
      const newRequests = performance.getEntriesByType('resource').slice(resourcesBefore).map(e => e.name);
      if (newRequests.length) throw new Error(`Unexpected inference requests: ${newRequests}`);
      runs.push({ sample, result, exports: output, resourceRequestsDuringInference: newRequests });
    }
  } finally {
    URL.createObjectURL = original;
    HTMLAnchorElement.prototype.click = click;
  }
  return { origin: location.origin, browser: navigator.userAgent, hardwareConcurrency: navigator.hardwareConcurrency,
    deviceMemoryGiB: navigator.deviceMemory ?? null, runs,
    caveat: 'Demo-sample controls exercised through Chrome MCP. OS file picker is unverified because MCP file upload denied the workspace paths. Other devices and word timestamp alignment are unqualified.' };
}
