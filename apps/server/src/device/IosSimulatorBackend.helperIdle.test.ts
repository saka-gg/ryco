/**
 * The helper process stops after an idle period without a call or a stream, and the next call
 * starts a new one transparently.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ProcessRunResult } from "../processRunner.ts";
import { HELPER_IDLE_STOP_MS, IosSimulatorBackend } from "./IosSimulatorBackend.ts";
import { HelperClient } from "./helperClient.ts";

const DEVICE = "AAAA-1111";

const result = (stdout: string): ProcessRunResult => ({
  stdout,
  stderr: "",
  code: 0,
  signal: null,
  timedOut: false,
});

const DEVICE_LIST_JSON = JSON.stringify({
  devices: {
    "com.apple.CoreSimulator.SimRuntime.iOS-26-0": [
      { udid: DEVICE, name: "iPhone 17 Pro", state: "Booted", isAvailable: true },
    ],
  },
});

/** A helper client that never spawns: requests answer in-process. */
class FakeHelper extends HelperClient {
  disposed = false;
  fakeStreaming = false;
  requests: string[] = [];

  constructor() {
    super({ binaryPath: "/nonexistent/ryco-device-helper" });
  }

  override get running(): boolean {
    return !this.disposed;
  }
  override get streaming(): boolean {
    return this.fakeStreaming;
  }
  override start(): void {}
  override async request(method: string): Promise<unknown> {
    if (method === "attach") {
      return { pointWidth: 393, pointHeight: 852, pixelWidth: 1179, pixelHeight: 2556, scale: 3 };
    }
    this.requests.push(method);
    return { ok: true };
  }
  override async startStream(): Promise<void> {
    this.fakeStreaming = true;
  }
  override async stopStream(): Promise<void> {
    this.fakeStreaming = false;
  }
  override async dispose(): Promise<void> {
    this.disposed = true;
  }
}

function makeBackend() {
  const helpers: FakeHelper[] = [];
  const backend = new IosSimulatorBackend({
    platform: "darwin",
    helperCacheRoot: "/tmp/ryco-device-test-cache",
    makeHelperClient: () => {
      const helper = new FakeHelper();
      helpers.push(helper);
      return helper;
    },
    run: async (command, args) => {
      if (command === "xcrun" && args[1] === "list") return result(DEVICE_LIST_JSON);
      if (command === "xcodebuild") return result("Xcode 26.2\nBuild version 17C52");
      return result("");
    },
  });
  Object.defineProperty(backend, "compileHelperIfNeeded", {
    value: async () => "/tmp/ryco-device-test-cache/ryco-device-helper",
  });
  // Streaming asserts helper capabilities, which need the real binary.
  Object.defineProperty(backend, "assertCapability", { value: async () => undefined });
  return { backend, helpers };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("helper idle stop", () => {
  it("stops the helper after the idle period and starts a new one on the next call", async () => {
    const { backend, helpers } = makeBackend();
    await backend.tap(DEVICE, 10, 10);
    expect(helpers).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(HELPER_IDLE_STOP_MS - 1);
    // A call inside the window restarts the countdown.
    await backend.tap(DEVICE, 20, 20);
    await vi.advanceTimersByTimeAsync(HELPER_IDLE_STOP_MS - 1);
    expect(helpers[0]!.disposed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(helpers[0]!.disposed).toBe(true);

    await backend.tap(DEVICE, 30, 30);
    expect(helpers).toHaveLength(2);
    expect(helpers[1]!.requests).toEqual(["tap"]);
    await backend.dispose();
  });

  it("keeps a streaming helper running, and counts down once the stream ends", async () => {
    const { backend, helpers } = makeBackend();
    await backend.attachStream(DEVICE, () => undefined);
    await vi.advanceTimersByTimeAsync(HELPER_IDLE_STOP_MS * 3);
    expect(helpers[0]!.disposed).toBe(false);

    await backend.detachStream(DEVICE);
    await vi.advanceTimersByTimeAsync(HELPER_IDLE_STOP_MS);
    expect(helpers[0]!.disposed).toBe(true);
    await backend.dispose();
  });
});
