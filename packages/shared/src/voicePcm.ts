// Recording format shared by every engine that transcribes a finished
// recording (Apple Speech on the Mac, cloud services through the environment)
// and by the environment that wraps uploads for a provider:
// 16 kHz mono 16-bit little-endian PCM. Pure arithmetic, so it runs in an
// AudioWorklet, the renderer, Electron's main process and tests alike.
// The resampler follows T3 Code's pcmResampler (MIT).

import { VOICE_PCM_SAMPLE_RATE } from "@ryco/contracts/voice";

/**
 * Low-pass filters and downsamples a capture stream to 16 kHz, keeping the
 * filter history and sample phase across capture blocks.
 */
export class PcmResampler {
  private readonly coefficients: Float64Array;
  private readonly history: Float32Array;
  private position = 0;
  private phase = 0;
  private readonly ratio: number;

  constructor(sampleRate: number) {
    if (!Number.isFinite(sampleRate) || sampleRate < VOICE_PCM_SAMPLE_RATE) {
      throw new Error("Microphone sample rate must be at least 16 kHz.");
    }
    this.ratio = sampleRate / VOICE_PCM_SAMPLE_RATE;
    this.coefficients = new Float64Array(sampleRate === VOICE_PCM_SAMPLE_RATE ? 1 : 63);
    this.history = new Float32Array(this.coefficients.length);
    const middle = (this.coefficients.length - 1) / 2;
    const cutoff = 7_200 / sampleRate;
    let sum = 0;
    for (let i = 0; i < this.coefficients.length; i++) {
      const x = i - middle;
      const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
      const window = middle === 0 ? 1 : 0.54 - 0.46 * Math.cos((Math.PI * i) / middle);
      this.coefficients[i] = sinc * window;
      sum += this.coefficients[i]!;
    }
    for (let i = 0; i < this.coefficients.length; i++) this.coefficients[i]! /= sum;
  }

  push(samples: Float32Array): Float32Array {
    const output: number[] = [];
    for (const sample of samples) {
      this.history[this.position] = sample;
      this.phase += 1;
      if (this.phase >= this.ratio) {
        this.phase -= this.ratio;
        let value = 0;
        for (let tap = 0; tap < this.coefficients.length; tap++) {
          const index = (this.position - tap + this.history.length) % this.history.length;
          value += this.history[index]! * this.coefficients[tap]!;
        }
        output.push(Math.max(-1, Math.min(1, value)));
      }
      this.position = (this.position + 1) % this.history.length;
    }
    return Float32Array.from(output);
  }

  /** The samples still held by the filter, pushed through with silence. */
  flush(): Float32Array {
    return this.coefficients.length === 1
      ? new Float32Array()
      : this.push(new Float32Array(this.history.length - 1));
  }
}

/** Averages a capture block's channels into one. */
export function mixToMono(channels: ReadonlyArray<Float32Array>): Float32Array {
  const first = channels[0];
  if (!first) return new Float32Array();
  if (channels.length === 1) return first;
  const mono = new Float32Array(first.length);
  for (const channel of channels) {
    for (let i = 0; i < mono.length; i++) mono[i]! += (channel[i] ?? 0) / channels.length;
  }
  return mono;
}

/** Float samples (-1…1) as 16-bit little-endian PCM bytes. */
export function floatToPcm16(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(i * 2, Math.round(sample * (sample < 0 ? 32_768 : 32_767)), true);
  }
  return bytes;
}

/** Joins PCM chunks into one buffer. */
export function concatPcm(chunks: ReadonlyArray<Uint8Array>): Uint8Array {
  let length = 0;
  for (const chunk of chunks) length += chunk.byteLength;
  const joined = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return joined;
}

/** Seconds of audio in 16 kHz 16-bit mono PCM. */
export function pcmDurationSeconds(byteLength: number): number {
  return byteLength / 2 / VOICE_PCM_SAMPLE_RATE;
}

/** A 44-byte WAV header followed by the PCM: what Apple Speech and cloud services read. */
export function pcm16ToWav(pcm: Uint8Array): Uint8Array {
  const wav = new Uint8Array(44 + pcm.byteLength);
  const view = new DataView(wav.buffer);
  const tag = (at: number, value: string) => {
    for (let i = 0; i < 4; i++) wav[at + i] = value.charCodeAt(i);
  };
  tag(0, "RIFF");
  view.setUint32(4, 36 + pcm.byteLength, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, VOICE_PCM_SAMPLE_RATE, true);
  view.setUint32(28, VOICE_PCM_SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, pcm.byteLength, true);
  wav.set(pcm, 44);
  return wav;
}

/**
 * A smoothed input level for the meter, 0…1, from blocks of samples: rises
 * quickly, falls slowly, so brief peaks read without flicker.
 */
export class PcmLevelMeter {
  private energy = 0;
  private samples = 0;
  private level = 0;
  private readonly sampleRate: number;
  /** Levels per second. */
  private readonly rate: number;

  constructor(sampleRate: number, rate = 20) {
    this.sampleRate = sampleRate;
    this.rate = rate;
  }

  /** Folds samples in; returns a new level each time a window completes. */
  push(samples: Float32Array): number | null {
    let reported: number | null = null;
    for (const sample of samples) {
      this.energy += sample * sample;
      this.samples++;
      if (this.samples >= this.sampleRate / this.rate) {
        const target = Math.min(1, Math.sqrt(this.energy / this.samples) * 4);
        const timeConstant = target > this.level ? 0.075 : 0.2;
        const decay = Math.exp(-this.samples / this.sampleRate / timeConstant);
        this.level = target + (this.level - target) * decay;
        reported = this.level;
        this.energy = 0;
        this.samples = 0;
      }
    }
    return reported;
  }
}

/** Base64 for a byte chunk, without `Buffer` or `btoa` limits on large strings. */
export function bytesToBase64(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out +=
      alphabet[(n >> 18) & 63]! +
      alphabet[(n >> 12) & 63]! +
      alphabet[(n >> 6) & 63]! +
      alphabet[n & 63]!;
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i]! << 16;
    out += `${alphabet[(n >> 18) & 63]!}${alphabet[(n >> 12) & 63]!}==`;
  } else if (rest === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out += `${alphabet[(n >> 18) & 63]!}${alphabet[(n >> 12) & 63]!}${alphabet[(n >> 6) & 63]!}=`;
  }
  return out;
}
