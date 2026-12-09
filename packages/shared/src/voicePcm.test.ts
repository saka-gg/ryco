import { describe, expect, it } from "vite-plus/test";

import {
  bytesToBase64,
  concatPcm,
  floatToPcm16,
  mixToMono,
  pcm16ToWav,
  pcmDurationSeconds,
  PcmLevelMeter,
  PcmResampler,
} from "./voicePcm.ts";

describe("voicePcm", () => {
  it("downsamples 48 kHz to 16 kHz and keeps phase across blocks", () => {
    const resampler = new PcmResampler(48_000);
    const first = resampler.push(new Float32Array(480));
    const second = resampler.push(new Float32Array(480));
    expect(first.length + second.length).toBe(320);
    expect(new PcmResampler(16_000).push(new Float32Array([0.5, -0.5]))).toEqual(
      new Float32Array([0.5, -0.5]),
    );
    expect(() => new PcmResampler(8_000)).toThrow();
  });

  it("encodes 16-bit little-endian PCM and a WAV header", () => {
    const pcm = floatToPcm16(new Float32Array([0, 1, -1, 2]));
    expect(Array.from(pcm)).toEqual([0, 0, 0xff, 0x7f, 0x00, 0x80, 0xff, 0x7f]);
    const wav = pcm16ToWav(pcm);
    const view = new DataView(wav.buffer);
    expect(String.fromCharCode(...wav.subarray(0, 4))).toBe("RIFF");
    expect(String.fromCharCode(...wav.subarray(8, 12))).toBe("WAVE");
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint32(40, true)).toBe(pcm.byteLength);
    expect(wav.subarray(44)).toEqual(pcm);
    expect(pcmDurationSeconds(32_000)).toBe(1);
  });

  it("mixes channels, joins chunks and meters levels", () => {
    expect(mixToMono([new Float32Array([1, 0]), new Float32Array([0, 1])])).toEqual(
      new Float32Array([0.5, 0.5]),
    );
    expect(concatPcm([new Uint8Array([1]), new Uint8Array([2, 3])])).toEqual(
      new Uint8Array([1, 2, 3]),
    );
    const meter = new PcmLevelMeter(100, 10);
    expect(meter.push(new Float32Array(5).fill(0.5))).toBeNull();
    expect(meter.push(new Float32Array(5).fill(0.5))).toBeGreaterThan(0);
  });

  it("encodes base64 like Buffer", () => {
    for (const length of [0, 1, 2, 3, 4, 5, 300]) {
      const bytes = Uint8Array.from({ length }, (_, i) => (i * 37) % 256);
      expect(bytesToBase64(bytes)).toBe(Buffer.from(bytes).toString("base64"));
    }
  });
});
