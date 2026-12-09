import { DictationFailure, concatPcm } from "@ryco/client-runtime/dictation";

import workletUrl from "./pcmCapture.worklet.ts?worker&url";

/** A recording in progress: 16 kHz mono 16-bit PCM, kept in memory only. */
export interface MicrophoneRecording {
  /** Stops the microphone and resolves with everything recorded. */
  readonly stop: () => Promise<Uint8Array>;
  /** Stops the microphone and drops the recording. */
  readonly cancel: () => void;
}

const STOP_TIMEOUT_MS = 5_000;

function captureFailure(error: unknown): DictationFailure {
  if (error instanceof DictationFailure) return error;
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return new DictationFailure("not-allowed");
  }
  if (name === "AbortError") return new DictationFailure("cancelled");
  return new DictationFailure("audio-capture");
}

/**
 * Opens the microphone and records until stopped. Rejects with a
 * `DictationFailure`: `not-allowed` for a denied permission, `audio-capture`
 * when there is no usable microphone (none, busy, or an insecure page that
 * has no `mediaDevices`), `cancelled` when `signal` aborted first.
 */
export async function openMicrophoneRecording(options: {
  readonly signal: AbortSignal;
  readonly onLevel: (level: number) => void;
  /** The longest recording was reached; the caller should stop. */
  readonly onLimit: () => void;
  /** The microphone went away mid-recording. */
  readonly onInterrupted: () => void;
}): Promise<MicrophoneRecording> {
  const { signal } = options;
  if (signal.aborted) throw new DictationFailure("cancelled");
  const mediaDevices = globalThis.navigator?.mediaDevices;
  if (!mediaDevices?.getUserMedia) throw new DictationFailure("audio-capture");
  let stream: MediaStream | null = null;
  let context: AudioContext | null = null;
  let node: AudioWorkletNode | null = null;
  const chunks: Uint8Array[] = [];
  let onStopped: (() => void) | null = null;
  let closed = false;

  const close = () => {
    if (closed) return;
    closed = true;
    node?.port.close();
    node?.disconnect();
    for (const track of stream?.getTracks() ?? []) track.stop();
    void context?.close().catch(() => undefined);
    options.onLevel(0);
  };
  const onAbort = () => close();
  signal.addEventListener("abort", onAbort, { once: true });

  try {
    stream = await mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    if (signal.aborted) throw new DictationFailure("cancelled");
    context = new AudioContext();
    await context.audioWorklet.addModule(workletUrl);
    if (signal.aborted) throw new DictationFailure("cancelled");
    node = new AudioWorkletNode(context, "ryco-pcm-capture", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
    });
    node.port.onmessage = ({ data }: MessageEvent<ArrayBuffer | number | "limit" | "stopped">) => {
      if (closed) return;
      if (data instanceof ArrayBuffer) chunks.push(new Uint8Array(data));
      else if (typeof data === "number") options.onLevel(data);
      else if (data === "limit") options.onLimit();
      else if (data === "stopped") onStopped?.();
    };
    node.onprocessorerror = () => options.onInterrupted();
    for (const track of stream.getAudioTracks()) {
      track.addEventListener("ended", () => !closed && options.onInterrupted(), { once: true });
    }
    context.createMediaStreamSource(stream).connect(node);
    // The processor outputs silence; connecting it keeps the graph pulling audio.
    node.connect(context.destination);
    await context.resume();
    if (signal.aborted) throw new DictationFailure("cancelled");
  } catch (error) {
    signal.removeEventListener("abort", onAbort);
    close();
    throw captureFailure(error);
  }

  const activeNode = node;
  return {
    stop: async () => {
      if (closed) return concatPcm(chunks);
      const flushed = new Promise<void>((resolve) => {
        onStopped = resolve;
        setTimeout(resolve, STOP_TIMEOUT_MS);
      });
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts take no target origin
      activeNode.port.postMessage("stop");
      await flushed;
      signal.removeEventListener("abort", onAbort);
      close();
      return concatPcm(chunks);
    },
    cancel: () => {
      signal.removeEventListener("abort", onAbort);
      close();
      chunks.length = 0;
    },
  };
}
