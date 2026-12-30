// The AudioContext resamples microphone input to 16 kHz before these render quanta.
class LocalPcmCapture extends AudioWorkletProcessor {
  constructor({ processorOptions } = {}) {
    super();
    this.buffer = new Float32Array(2048);
    this.used = 0;
    this.frames = 0;
    this.maxSamples = processorOptions?.maxSamples ?? 3600 * 16000;
    this.active = true;
    this.port.onmessage = ({ data }) => {
      if (data === 'stop') {
        this.flush();
        this.active = false;
        this.port.postMessage({ type: 'stopped' });
      }
    };
  }
  flush() {
    if (!this.used) return;
    const pcm = this.buffer.slice(0, this.used);
    this.port.postMessage({ type: 'pcm', pcm }, [pcm.buffer]);
    this.used = 0;
  }
  process(inputs) {
    if (!this.active) return true;
    const input = inputs[0]?.[0];
    if (!input) return true;
    for (const sample of input) {
      if (this.frames >= this.maxSamples) {
        this.flush();
        this.active = false;
        this.port.postMessage({ type: 'limit' });
        break;
      }
      this.buffer[this.used++] = sample;
      this.frames++;
      if (this.used === this.buffer.length) this.flush();
    }
    return true;
  }
}
registerProcessor('local-pcm-capture', LocalPcmCapture);
