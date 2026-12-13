// Runs on the audio thread: collects the captured stream into blocks of about 100 ms of
// interleaved float32 stereo and posts each block (its ArrayBuffer is transferred, not copied).
class RecorderCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.blockFrames = Math.round(sampleRate / 10);
    this.buffer = new Float32Array(this.blockFrames * 2);
    this.filled = 0;
  }

  process(inputs) {
    const input = inputs[0];
    const left = input && input.length > 0 ? input[0] : null;
    // No channel at all (the source is not delivering): the audio clock still runs, so keep the
    // timeline with zeros instead of leaving a hole.
    const frames = left ? left.length : 128;
    const right = input && input.length > 1 ? input[1] : left;
    for (let i = 0; i < frames; i++) {
      this.buffer[this.filled++] = left ? left[i] : 0;
      this.buffer[this.filled++] = right ? right[i] : 0;
      if (this.filled === this.buffer.length) {
        this.port.postMessage(this.buffer.buffer, [this.buffer.buffer]);
        this.buffer = new Float32Array(this.blockFrames * 2);
        this.filled = 0;
      }
    }
    return true;
  }
}

registerProcessor('recorder-capture', RecorderCapture);
