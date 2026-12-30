async () => {
  const wait = async predicate => { const start = performance.now(); while (!predicate()) { if (performance.now() - start > 25000) throw new Error(document.getElementById('status').textContent); await new Promise(r => setTimeout(r, 50)); } };
  await wait(() => !document.querySelector('[data-format=json]').disabled);
  document.getElementById('book-pause').click();
  await wait(() => document.getElementById('book-pause').textContent.includes('Resume'));
  const original = URL.createObjectURL, click = HTMLAnchorElement.prototype.click;
  let blob;
  URL.createObjectURL = value => { blob = value; return original(value); };
  HTMLAnchorElement.prototype.click = function () {};
  try {
    document.querySelector('[data-format=json]').click();
    const partial = JSON.parse(await blob.text());
    if (partial.complete || !partial.words.length) throw new Error('Partial export is incorrect');
    await new Promise(r => setTimeout(r, 300));
    document.querySelector('[data-format=json]').click();
    const paused = JSON.parse(await blob.text());
    if (paused.parts !== partial.parts) throw new Error('Progress continued after pause acknowledgment');
    window.__bookTest.partial = { parts: partial.parts, words: partial.words.length, until: partial.processedUntilSeconds, complete: partial.complete };
    document.getElementById('book-pause').click();
    return { pausePassed: true, partial: window.__bookTest.partial };
  } finally { URL.createObjectURL = original; HTMLAnchorElement.prototype.click = click; }
}
