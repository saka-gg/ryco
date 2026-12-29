import type { DeviceFrameSource } from "@ryco/client-runtime/connection";
import type { DeviceRpcClient } from "@ryco/client-runtime/rpc";
import {
  createDeviceFrameGateState,
  DEVICE_FIRST_FRAME_TIMEOUT_MS,
  stepDeviceFrameGate,
} from "@ryco/client-runtime/deviceVideo";
import type { DeviceUdid } from "@ryco/contracts";
import {
  DEVICE_INPUT_ERROR_MESSAGE,
  decodeDeviceLiveInputServerMessage,
  type DeviceLiveInput,
} from "@ryco/shared/deviceLiveInput";

import type { RemoteFrameKind } from "../../remoteScreens/remoteFrames.ts";

/** Each unanswered request for a first picture doubles the wait, up to this. */
const FIRST_FRAME_TIMEOUT_MAX_MS = 30_000;
/** A decoder that gave up this often on one stream will not manage the next keyframe either. */
const MAX_DECODER_FAILURES = 3;
const DECODER_FAILURES_WITHIN_MS = 60_000;

export type LiveVideoStatus = "connecting" | "streaming" | "recovering";

export interface LiveVideo {
  readonly status: () => LiveVideoStatus;
  /** The device takes live input from this phone on this socket. */
  readonly inputReady: () => boolean;
  /** False when nothing was sent. */
  readonly sendInput: (input: DeviceLiveInput) => boolean;
  /** The view drew a picture. */
  readonly drawn: () => void;
  /** The view's decoder gave up. */
  readonly decoderFailed: () => void;
  readonly close: () => void;
}

/**
 * One device's H.264 stream. The frame source supervises the socket; this decides which frames a
 * decoder may take (`stepDeviceFrameGate`, as every client does), hands them to the view that
 * decodes, and asks for a fresh keyframe when one is due.
 */
export function openLiveVideo(options: {
  readonly open: NonNullable<DeviceRpcClient["openFrameSource"]>;
  readonly udid: DeviceUdid;
  readonly show: (kind: RemoteFrameKind, data: Uint8Array) => void;
  readonly onChange: () => void;
  readonly onInputError: (message: string) => void;
  /** This connection, or this phone, cannot show the stream: take screenshots. */
  readonly onUnsupported: () => void;
}): LiveVideo {
  const { onChange, udid } = options;
  let closed = false;
  let status: LiveVideoStatus = "connecting";
  let inputReady = false;
  let gate = createDeviceFrameGateState();
  let failures = 0;
  let lastFailure = 0;
  let timeoutMs = DEVICE_FIRST_FRAME_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let source: DeviceFrameSource | null = null;

  const report = (next: LiveVideoStatus, ready = inputReady) => {
    if (next === status && ready === inputReady) return;
    status = next;
    inputReady = ready;
    onChange();
  };
  const stopTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  /** Asks again, less and less often, until a picture is drawn: a still device sends none itself. */
  const awaitPicture = () => {
    stopTimer();
    timer = setTimeout(() => {
      timeoutMs = Math.min(timeoutMs * 2, FIRST_FRAME_TIMEOUT_MAX_MS);
      source?.requestResync();
      awaitPicture();
    }, timeoutMs);
  };
  const unsupported = () => {
    if (closed) return;
    close();
    options.onUnsupported();
  };
  const close = () => {
    if (closed) return;
    closed = true;
    stopTimer();
    source?.close();
  };

  source = options.open(udid, {
    onFrame: ({ header, payload }) => {
      if (closed) return;
      const step = stepDeviceFrameGate(gate, header, udid);
      gate = step.state;
      if (step.requestKeyframe) {
        source?.requestResync();
        awaitPicture();
      }
      if (step.action.kind === "configure") options.show("video-config", payload);
      else if (step.action.kind === "decode") {
        options.show(step.action.keyframe ? "video-key" : "video-delta", payload);
      }
    },
    onReset: (reason) => {
      if (closed) return;
      if (reason === "unavailable") {
        unsupported();
        return;
      }
      gate = createDeviceFrameGateState();
      awaitPicture();
      if (reason === "decode-failed") source?.requestResync();
      // A dropped socket takes live input with it; the next one says so itself.
      report("recovering", reason === "decode-failed" ? inputReady : false);
    },
    onText: (text) => {
      if (closed) return;
      const message = decodeDeviceLiveInputServerMessage(text);
      if (message === null) return;
      if (message.type === DEVICE_INPUT_ERROR_MESSAGE) options.onInputError(message.message);
      else report(status, message.input);
    },
  });
  awaitPicture();

  return {
    status: () => status,
    inputReady: () => inputReady,
    sendInput: (input) => inputReady && source?.sendText(JSON.stringify(input)) === true,
    drawn: () => {
      if (closed) return;
      stopTimer();
      timeoutMs = DEVICE_FIRST_FRAME_TIMEOUT_MS;
      report("streaming");
    },
    decoderFailed: () => {
      if (closed) return;
      // One now and then is not a stream this phone cannot show.
      if (Date.now() - lastFailure > DECODER_FAILURES_WITHIN_MS) failures = 0;
      lastFailure = Date.now();
      failures += 1;
      if (failures >= MAX_DECODER_FAILURES) {
        unsupported();
        return;
      }
      gate = createDeviceFrameGateState();
      source?.requestResync();
      awaitPicture();
      report("recovering");
    },
    close,
  };
}
