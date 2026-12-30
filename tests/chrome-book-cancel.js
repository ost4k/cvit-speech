async () => {
  if (!location.search.includes('test=book') || !document.getElementById('mic-stop').disabled) throw new Error('Use own test tab');
  const $ = id => document.getElementById(id);
  const wait = async predicate => { const start = performance.now(); while (!predicate()) { if (performance.now() - start > 25000) throw new Error($('status').textContent); await new Promise(r => setTimeout(r, 50)); } };
  $('run').click();
  await wait(() => !document.querySelector('[data-format=json]').disabled);
  $('cancel').click();
  await wait(() => !$('file').disabled);
  const original = URL.createObjectURL, click = HTMLAnchorElement.prototype.click;
  let blob;
  URL.createObjectURL = value => { blob = value; return original(value); };
  HTMLAnchorElement.prototype.click = function () {};
  try {
    document.querySelector('[data-format=json]').click();
    const first = JSON.parse(await blob.text());
    await new Promise(r => setTimeout(r, 500));
    document.querySelector('[data-format=json]').click();
    const second = JSON.parse(await blob.text());
    if (first.complete || !first.words.length || second.parts !== first.parts || !$('status').textContent.startsWith('Canceled')) throw new Error('Cancellation failed to retain/fence partial result');
    return { passed: true, complete: first.complete, parts: first.parts, untilSeconds: first.processedUntilSeconds, words: first.words.length, lateResultsIgnored: true };
  } finally { URL.createObjectURL = original; HTMLAnchorElement.prototype.click = click; }
}
