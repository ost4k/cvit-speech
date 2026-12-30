async () => {
  if (location.origin !== 'http://127.0.0.1:18765' || !location.search.includes('test=stream')) throw new Error('Use the independent test tab');
  if (!document.getElementById('mic-stop').disabled) throw new Error('Refuse to interrupt an active dictation');
  const $ = id => document.getElementById(id);
  const wait = async predicate => {
    const start = performance.now();
    while (!predicate()) {
      if (performance.now() - start > 20000) throw new Error($('status').textContent);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  };
  const selectFile = file => {
    const transfer = new DataTransfer();
    transfer.items.add(file);
    $('file').files = transfer.files;
    $('file').dispatchEvent(new Event('change'));
  };
  const bytes = await (await fetch('./samples/human-en.wav')).arrayBuffer();
  if (!$('load').disabled) await $('load').onclick();
  selectFile(new File([bytes], 'test-owned-local-file.wav', { type: 'audio/wav' }));
  await wait(() => !$('run').disabled);
  $('language').value = 'en';
  const resourcesBefore = performance.getEntriesByType('resource').length;
  $('run').click();
  await wait(() => !document.querySelector('[data-format=json]').disabled);
  if (!$('transcript-lines').textContent.includes('satellite')) throw new Error('File input flow failed');
  if (performance.getEntriesByType('resource').length !== resourcesBefore) throw new Error('File inference made a network request');

  // Reject 121 seconds from the header before invoking the browser audio decoder.
  const oversized = new ArrayBuffer(44 + 121 * 16000 * 2);
  const view = new DataView(oversized);
  const tag = (at, value) => [...value].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  tag(0, 'RIFF'); view.setUint32(4, oversized.byteLength - 8, true); tag(8, 'WAVE'); tag(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true); view.setUint32(28, 32000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  tag(36, 'data'); view.setUint32(40, oversized.byteLength - 44, true);
  selectFile(new File([oversized], 'too-long.wav', { type: 'audio/wav' }));
  await wait(() => !$('run').disabled);
  $('run').click();
  await wait(() => !$('file').disabled);
  if (!$('status').textContent.includes('120 seconds')) throw new Error('Duration bound not enforced');

  document.querySelector('[data-sample=mixed]').click();
  await wait(() => !$('file').disabled);
  $('run').click();
  await wait(() => $('status').textContent === 'Transcribing…');
  $('cancel').click();
  await new Promise(resolve => setTimeout(resolve, 300));
  if (!$('status').textContent.startsWith('Canceled') || !document.querySelector('[data-format=json]').disabled) throw new Error('Late result after cancel');
  document.querySelector('[name=source][value=live]').click();
  await $('load').onclick();

  const original = navigator.mediaDevices.getUserMedia;
  let lateTrackStopped = false;
  try {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('test denial', 'NotAllowedError'); };
    $('mic-start').click();
    await wait(() => !$('load').disabled);
    if (!$('status').textContent.includes('not granted')) throw new Error('Permission denial not handled');
    await $('load').onclick();
    let allow;
    navigator.mediaDevices.getUserMedia = () => new Promise(resolve => { allow = resolve; });
    $('mic-start').click();
    await wait(() => Boolean(allow));
    $('cancel').click();
    allow({ getTracks: () => [{ stop() { lateTrackStopped = true; } }] });
    await new Promise(resolve => setTimeout(resolve, 300));
    if (!lateTrackStopped || !$('status').textContent.startsWith('Canceled')) throw new Error('Late permission capture was not stopped');
  } finally { navigator.mediaDevices.getUserMedia = original; }
  await $('load').onclick();
  return { fileInputFlow: true, osPicker: 'not exercised; test-owned File assigned with DataTransfer', zeroFileInferenceNetwork: true,
    durationBound: true, cancellationFenced: true, permissionDenialHandled: true, latePermissionTrackStopped: lateTrackStopped,
    realMicrophoneRequested: false, warmLoad: $('model-status').textContent };
}
