async () => {
  const start = performance.now();
  while (document.getElementById('file').disabled) { if (performance.now() - start > 25000) return { running: true, status: document.getElementById('status').textContent }; await new Promise(r => setTimeout(r, 100)); }
  const original = URL.createObjectURL, click = HTMLAnchorElement.prototype.click;
  let blob;
  URL.createObjectURL = value => { blob = value; return original(value); };
  HTMLAnchorElement.prototype.click = function () {};
  try {
    document.querySelector('[data-format=json]').click();
    if (!blob) throw new Error(document.getElementById('status').textContent);
    const output = JSON.parse(await blob.text());
    if (!output.complete || output.durationSeconds < 179.9 || output.words.at(-1).end < 170 || output.chapters.length !== 2) throw new Error('Audiobook result incomplete');
    if (!output.segments.some(s => s.chapter === 'Test chapter 2')) throw new Error('Chapter mapping missing');
    for (const [i, word] of output.words.entries()) if (!Number.isFinite(word.start) || word.start < 0 || word.end < word.start || word.end > output.durationSeconds + .5 || i && word.start < output.words[i - 1].start) throw new Error('Invalid absolute timestamps');
    document.querySelector('[data-format=txt]').click();
    if (!(await blob.text()).includes('Test chapter 2')) throw new Error('TXT chapter headings missing');
    const requests = performance.getEntriesByType('resource').slice(window.__bookTest.resourcesBefore).map(e => e.name);
    if (requests.some(url => !url.startsWith(location.origin))) throw new Error('Unexpected remote requests');
    return { complete: true, durationSeconds: output.durationSeconds, words: output.words.length, parts: output.parts, chapters: output.chapters.length,
      lastWordSeconds: output.words.at(-1).end, metrics: output.metrics, partial: window.__bookTest.partial ?? null, requests,
      elapsedMs: performance.now() - window.__bookTest.started, input: 'public FLEURS repeated to 180s; no private content' };
  } finally { URL.createObjectURL = original; HTMLAnchorElement.prototype.click = click; }
}
