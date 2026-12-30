// Pinned self-contained upstream bundle; no remote scripts, enhancement model or nested worker.
importScripts('./vendor/ogg-opus-decoder.min.js');
let decoder;
self.onmessage = async ({ data }) => {
  try {
    let result;
    if (data.type === 'init') {
      decoder = new self['ogg-opus-decoder'].OggOpusDecoder({ sampleRate: 16000, speechQualityEnhancement: 'none' });
      await decoder.ready;
      result = { ready: true };
    } else if (data.type === 'decode') result = await decoder.decode(data.bytes);
    else if (data.type === 'flush') result = await decoder.flush();
    else throw new Error('Unknown Opus command.');
    const transfer = result.channelData?.map(channel => channel.buffer) ?? [];
    postMessage({ result }, [...new Set(transfer)]);
  } catch { postMessage({ error: 'Could not decode Ogg Opus. Check the file format and integrity.' }); }
};
