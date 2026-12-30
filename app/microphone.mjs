export class LocalMicrophone {
  #context;
  #stream;
  #borrowedStream;
  #ownsContext = false;
  #trackEnded;
  #source;
  #node;
  #closed = false;
  #onStopped;
  constructor(onSamples, onLimit, onError, audioContext, stream, maxSamples = 3600 * 16000) {
    this.onSamples = onSamples;
    this.onLimit = onLimit;
    this.onError = onError;
    this.#context = audioContext;
    this.#borrowedStream = stream;
    this.#ownsContext = !!audioContext && !stream;
    this.maxSamples = maxSamples;
  }
  async start() {
    if (this.#closed) return;
    if (!globalThis.AudioWorkletNode || (!this.#borrowedStream && !globalThis.navigator?.mediaDevices?.getUserMedia)) {
      throw new Error('This browser does not support local dictation.');
    }
    if (!this.#context) {
      this.#context = new AudioContext({ sampleRate: 16000, latencyHint: 'interactive' });
      this.#ownsContext = true;
    }
    if (this.#context.sampleRate !== 16000) throw new Error('A 16 kHz audio context is required.');
    await this.#context.resume();
    await this.#context.audioWorklet.addModule(new URL('./microphone-worklet.mjs', import.meta.url));
    if (this.#closed) return;
    const stream = this.#borrowedStream ?? await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }, video: false });
    if (this.#closed) {
      if (!this.#borrowedStream) for (const track of stream.getTracks()) track.stop();
      return;
    }
    this.#stream = stream;
    const tracks = stream.getAudioTracks();
    if (!tracks.some(track => track.readyState === 'live')) throw new Error('The audio stream has no live track.');
    this.#trackEnded = () => { if (!this.#closed) this.onLimit('Microphone disconnected.'); };
    for (const track of tracks) track.addEventListener('ended', this.#trackEnded);
    this.#source = this.#context.createMediaStreamSource(stream);
    this.#node = new AudioWorkletNode(this.#context, 'local-pcm-capture', { channelCount: 1, channelCountMode: 'explicit',
      numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { maxSamples: this.maxSamples } });
    this.#node.onprocessorerror = () => this.onError(new Error('The audio processor stopped.'));
    this.#node.port.onmessage = ({ data }) => {
      if (data.type === 'pcm') this.onSamples(data.pcm);
      else if (data.type === 'limit') this.onLimit('The transcription duration limit was reached.', 'duration');
      else if (data.type === 'stopped') this.#onStopped?.();
    };
    this.#source.connect(this.#node);
    this.#node.connect(this.#context.destination); // Worklet output is silence: no microphone monitoring.
  }
  async stop() {
    this.#closed = true;
    const node = this.#node;
    this.#disconnectInput();
    try {
      if (!node) return;
      let timeout;
      const flushed = new Promise((resolve, reject) => {
        this.#onStopped = resolve;
        timeout = setTimeout(() => reject(new Error('Could not finish the audio stream. Try again.')), 2000);
      });
      try {
        node.port.postMessage('stop');
        await flushed;
      } finally {
        clearTimeout(timeout);
      }
    } finally {
      this.#disconnectNode();
      await this.#closeContext();
    }
  }
  cancel() {
    this.#closed = true;
    this.#disconnectInput();
    this.#disconnectNode();
    this.#onStopped?.();
    this.#closeContext()?.catch(() => {});
  }

  #disconnectInput() {
    for (const track of this.#stream?.getAudioTracks() ?? []) track.removeEventListener('ended', this.#trackEnded);
    if (!this.#borrowedStream) for (const track of this.#stream?.getTracks() ?? []) track.stop();
    this.#stream = undefined;
    this.#source?.disconnect();
    this.#source = undefined;
  }

  #disconnectNode() {
    this.#node?.disconnect();
    this.#node?.port.close();
    this.#node = undefined;
  }

  #closeContext() {
    if (this.#ownsContext && this.#context.state !== 'closed') return this.#context.close();
  }
}
