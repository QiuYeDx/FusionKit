// Runs on the audio thread: collects the captured stream into blocks of about 100 ms of
// interleaved float32 stereo and posts each block (its ArrayBuffer is transferred, not copied).
class RecorderCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.blockFrames = Math.round(sampleRate / 10);
    this.buffer = new Float32Array(this.blockFrames * 2);
    this.filled = 0;
    this.sequence = 0;
    this.missing = 0;
    if (options?.processorOptions?.dual) {
      this.input = new Float32Array(this.buffer.length);
    }
    this.epoch = options?.processorOptions?.epoch || 0;
    this.paused = !!options?.processorOptions?.paused;
    this.port.onmessage = ({ data }) => {
      if (typeof data === 'number') { this.missing = data & 3; return; }
      if (!Number.isSafeInteger(data?.epoch) || data.epoch <= this.epoch) return;
      this.epoch = data.epoch;
      this.paused = data.paused;
      // Drop the partial block on BOTH edges. Every sample is overwritten before posting.
      this.filled = this.blockMask = this.sequence = 0;
    };
    this.blockMask = 0;
  }

  process(inputs) {
    if (this.paused) return true;
    const input = inputs[0];
    const left = input && input.length > 0 ? input[0] : null;
    // No channel at all (the source is not delivering): the audio clock still runs, so keep the
    // timeline with zeros instead of leaving a hole.
    const frames = left ? left.length : 128;
    const right = input && input.length > 1 ? input[1] : left;
    for (let i = 0; i < frames; i++) {
      if (this.input) {
        const mic = inputs[1];
        this.blockMask |= this.missing;
        this.input[this.filled] = this.missing & 2 ? 0 : (mic?.[0]?.[i] ?? 0);
        this.input[this.filled + 1] = this.missing & 2 ? 0 : ((mic?.[1] || mic?.[0])?.[i] ?? 0);
      }
      this.buffer[this.filled++] = left && !(this.missing & 1) ? left[i] : 0;
      this.buffer[this.filled++] = right && !(this.missing & 1) ? right[i] : 0;
      if (this.filled === this.buffer.length) {
        if (this.input) {
          const system = this.buffer.buffer, input = this.input.buffer;
          this.port.postMessage({ epoch: this.epoch, system, input, sequence: this.sequence++, missing: this.blockMask }, [system, input]);
          this.blockMask = 0;
          this.input = new Float32Array(this.blockFrames * 2);
        } else this.port.postMessage({ epoch: this.epoch, sequence: this.sequence++, system: this.buffer.buffer }, [this.buffer.buffer]);
        this.buffer = new Float32Array(this.blockFrames * 2);
        this.filled = 0;
      }
    }
    return true;
  }
}

registerProcessor('recorder-capture', RecorderCapture);
