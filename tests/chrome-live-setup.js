async () => {
  if (location.origin !== 'http://127.0.0.1:18765') throw new Error('Wrong origin');
  if (!document.getElementById('mic-stop').disabled) throw new Error('Refuse to inspect an existing dictation');
  document.querySelector('[name=source][value=live]').click();
  const bytes = await (await fetch('./samples/human-uk.wav')).arrayBuffer();
  const playback = new AudioContext({ sampleRate: 16000 });
  const buffer = await playback.decodeAudioData(bytes);
  const destination = playback.createMediaStreamDestination();
  const source = playback.createBufferSource();
  source.buffer = buffer;
  source.connect(destination);
  const test = { original: navigator.mediaDevices.getUserMedia, playback, source, stream: destination.stream, ended: false, partials: [] };
  source.onended = () => { test.ended = true; };
  navigator.mediaDevices.getUserMedia = async () => {
    test.calls = (test.calls ?? 0) + 1;
    await playback.resume();
    source.start(playback.currentTime + .3);
    return destination.stream;
  };
  test.observer = new MutationObserver(() => {
    if (document.getElementById('status').textContent.startsWith('Microphone active')) {
      const text = document.getElementById('transcript').textContent;
      if (text && text !== 'Waiting for speech…') test.partials.push(text);
    }
  });
  test.observer.observe(document.getElementById('transcript'), { childList: true, subtree: true, characterData: true });
  test.resourcesBefore = performance.getEntriesByType('resource').length;
  window.__speechLiveTest = test;
  return { installed: true, durationSeconds: buffer.duration, actualMicrophoneRequested: false };
}
