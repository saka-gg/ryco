// Runs in the AudioWorklet scope: mixes the microphone to mono, downsamples it
// to 16 kHz 16-bit PCM for transcription, and meters the input level. Posts
// PCM chunks (ArrayBuffer), levels (number), "limit" when the longest
// recording is reached, and "stopped" once a stop request has flushed.

import { VOICE_PCM_SAMPLE_RATE, VOICE_RECORDING_MAX_SECONDS } from "@ryco/contracts/voice";
import { floatToPcm16, mixToMono, PcmLevelMeter, PcmResampler } from "@ryco/shared/voicePcm";

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

/** Half a second of 16 kHz audio per message. */
const CHUNK_SAMPLES = VOICE_PCM_SAMPLE_RATE / 2;
const MAX_SAMPLES = VOICE_PCM_SAMPLE_RATE * VOICE_RECORDING_MAX_SECONDS;

class RycoPcmCaptureProcessor extends AudioWorkletProcessor {
  private readonly resampler = new PcmResampler(sampleRate);
  private readonly meter = new PcmLevelMeter(sampleRate);
  private chunk = new Float32Array(CHUNK_SAMPLES);
  private length = 0;
  private total = 0;
  private recording = true;

  constructor() {
    super();
    this.port.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (data !== "stop" || !this.recording) return;
      this.recording = false;
      this.append(this.resampler.flush());
      this.publish();
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts take no target origin
      this.port.postMessage("stopped");
    };
  }

  private publish(): void {
    if (this.length === 0) return;
    const pcm = floatToPcm16(this.chunk.subarray(0, this.length));
    this.length = 0;
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts take no target origin
    this.port.postMessage(pcm.buffer, [pcm.buffer]);
  }

  private append(samples: Float32Array): void {
    for (const sample of samples) {
      if (this.total >= MAX_SAMPLES) {
        this.recording = false;
        this.publish();
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts take no target origin
        this.port.postMessage("limit");
        return;
      }
      this.chunk[this.length++] = sample;
      this.total++;
      if (this.length === this.chunk.length) this.publish();
    }
  }

  process(inputs: Float32Array[][]): boolean {
    if (!this.recording) return true;
    const channels = inputs[0];
    if (!channels?.[0]) return true;
    const mono = mixToMono(channels);
    const level = this.meter.push(mono);
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts take no target origin
    if (level !== null) this.port.postMessage(level);
    this.append(this.resampler.push(mono));
    return true;
  }
}

registerProcessor("ryco-pcm-capture", RycoPcmCaptureProcessor);
