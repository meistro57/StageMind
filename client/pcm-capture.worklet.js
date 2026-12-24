/* global AudioWorkletProcessor, registerProcessor, sampleRate */
// StageMind microphone capture AudioWorklet processor.
//
// Runs on the audio rendering thread and forwards bounded mono Float32 frames
// to the main thread for downsampling, gain, VAD and PCM16 packetisation. It
// never connects microphone audio to an audible output.

const DEFAULT_FRAME_MS = 40;

class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const requested = Number(options?.processorOptions?.frameMs);
    this.frameMs = Number.isFinite(requested) && requested > 0 ? Math.min(200, requested) : DEFAULT_FRAME_MS;
    this.contextRate = typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : 48000;
    this.frameFrames = Math.max(128, Math.round((this.frameMs / 1000) * this.contextRate));
    this.allocate();
    this.active = true;
    this.port.onmessage = (event) => {
      if (event?.data?.type === 'stop') {
        this.active = false;
      } else if (event?.data?.type === 'start') {
        this.active = true;
        this.offset = 0;
      }
    };
  }

  allocate() {
    this.buffer = new Float32Array(this.frameFrames);
    this.offset = 0;
  }

  flush() {
    if (this.offset <= 0) return;
    const output = this.buffer.slice(0, this.offset);
    this.port.postMessage({ type: 'frame', samples: output, sampleRate: this.contextRate }, [output.buffer]);
    this.allocate();
  }

  process(inputs) {
    const input = inputs && inputs[0] && inputs[0][0];
    if (!this.active || !input || input.length === 0) return true;
    let read = 0;
    while (read < input.length) {
      const remaining = this.frameFrames - this.offset;
      const take = Math.min(remaining, input.length - read);
      for (let index = 0; index < take; index += 1) {
        this.buffer[this.offset + index] = input[read + index];
      }
      this.offset += take;
      read += take;
      if (this.offset >= this.frameFrames) this.flush();
    }
    return true;
  }
}

registerProcessor('stagemind-pcm-capture', PcmCaptureProcessor);
