async () => {
  if (location.origin !== 'http://127.0.0.1:18765' || !location.search.includes('test=book')) throw new Error('Use a separate book test tab');
  if (!document.getElementById('mic-stop').disabled) throw new Error('Active dictation');
  const load = document.getElementById('load');
  if (!load.disabled) load.click();
  const bytes = await (await fetch('./samples/book-test.opus')).blob();
  const assign = (id, file) => { const transfer = new DataTransfer(); transfer.items.add(file); const input = document.getElementById(id); input.files = transfer.files; input.dispatchEvent(new Event('change')); };
  assign('file', new File([bytes], 'public-180-seconds.opus', { type: 'audio/ogg' }));
  assign('chapters', new File(['00:00 - 01:30 - Test chapter 1\n01:30 - 03:00 - Test chapter 2'], 'test-chapters.txt', { type: 'text/plain' }));
  const start = performance.now();
  while (document.getElementById('run').disabled || !load.disabled) { if (performance.now() - start > 10000) throw new Error('Model load failed'); await new Promise(r => setTimeout(r, 30)); }
  if (document.getElementById('browser-options').hidden) throw new Error('Opus was not selected for streaming');
  window.__bookTest = { resourcesBefore: performance.getEntriesByType('resource').length, started: performance.now(), bytes: bytes.size };
  document.getElementById('run').click();
  return { started: true, publicFixtureBytes: bytes.size, durationSeconds: 180 };
}
