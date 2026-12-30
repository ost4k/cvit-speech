async () => {
  const test = window.__speechLiveTest;
  if (!test) throw new Error('Test setup missing');
  if (test.calls !== 1) throw new Error('Synthetic stream was not requested; refuse to inspect any other recording');
  const wait = async predicate => {
    const start = performance.now();
    while (!predicate()) {
      if (performance.now() - start > 25000) throw new Error(document.getElementById('status').textContent);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  };
  let originalCreate;
  let originalClick;
  try {
    await wait(() => test.ended);
    document.getElementById('mic-stop').click();
    await wait(() => !document.querySelector('[data-format=json]').disabled);
    let blob;
    originalCreate = URL.createObjectURL;
    originalClick = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = value => { blob = value; return originalCreate(value); };
    HTMLAnchorElement.prototype.click = function () {};
    document.querySelector('[data-format=json]').click();
    const output = JSON.parse(await blob.text());
    const network = performance.getEntriesByType('resource').slice(test.resourcesBefore).map(e => e.name);
    if (output.mode !== 'live' || output.words.length < 3 || test.partials.length < 1) throw new Error('Live ASR did not produce partial and final words');
    if (test.stream.getTracks().some(track => track.readyState !== 'ended')) throw new Error('Audio track was not stopped');
    if (network.some(url => !url.endsWith('/microphone-worklet.mjs'))) throw new Error('Unexpected network during live ASR');
    return { output, partialUpdates: test.partials.length, partialExamples: test.partials.slice(0, 4),
      allTracksStopped: true, network, actualMicrophoneRequested: false,
      caveat: 'getUserMedia boundary supplied an actual MediaStream from an attributed test WAV; production AudioWorklet, worker and live ASR used. Physical microphone and permission UI remain unverified.' };
  } finally {
    test.observer.disconnect();
    navigator.mediaDevices.getUserMedia = test.original;
    for (const track of test.stream.getTracks()) track.stop();
    await test.playback.close();
    if (originalCreate) URL.createObjectURL = originalCreate;
    if (originalClick) HTMLAnchorElement.prototype.click = originalClick;
    delete window.__speechLiveTest;
  }
}
