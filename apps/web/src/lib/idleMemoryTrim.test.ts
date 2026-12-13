import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  installIdleMemoryTrim,
  listIdleMemoryTrims,
  registerIdleMemoryTrim,
  trimIdleMemoryCaches,
} from "./idleMemoryTrim";

const unregister: Array<() => void> = [];

afterEach(() => {
  for (const release of unregister.splice(0)) release();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function fakeAttention() {
  let attentive = true;
  const listeners = new Set<(attentive: boolean) => void>();
  return {
    attention: {
      isAttentive: () => attentive,
      subscribe: (listener: (attentive: boolean) => void) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    },
    set(next: boolean) {
      attentive = next;
      for (const listener of [...listeners]) listener(next);
    },
    listenerCount: () => listeners.size,
  };
}

describe("idleMemoryTrim", () => {
  it("runs every registered trim in registration order", () => {
    const calls: string[] = [];
    unregister.push(registerIdleMemoryTrim("first", () => calls.push("first")));
    unregister.push(registerIdleMemoryTrim("second", () => calls.push("second")));

    expect(trimIdleMemoryCaches()).toEqual({ trimmed: ["first", "second"], failed: [] });
    expect(calls).toEqual(["first", "second"]);
  });

  it("keeps trimming after one trim throws", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const after = vi.fn();
    unregister.push(
      registerIdleMemoryTrim("broken", () => {
        throw new Error("boom");
      }),
    );
    unregister.push(registerIdleMemoryTrim("after", after));

    expect(trimIdleMemoryCaches()).toEqual({ trimmed: ["after"], failed: ["broken"] });
    expect(after).toHaveBeenCalledTimes(1);
  });

  it("stops running a trim once it is unregistered, even under a repeated name", () => {
    const kept = vi.fn();
    const dropped = vi.fn();
    unregister.push(registerIdleMemoryTrim("cache", kept));
    const release = registerIdleMemoryTrim("cache", dropped);
    expect(listIdleMemoryTrims()).toEqual(["cache", "cache"]);

    release();
    trimIdleMemoryCaches();

    expect(kept).toHaveBeenCalledTimes(1);
    expect(dropped).not.toHaveBeenCalled();
    expect(listIdleMemoryTrims()).toEqual(["cache"]);
  });

  it("trims once the app has stayed away for the delay", () => {
    vi.useFakeTimers();
    const app = fakeAttention();
    const trim = vi.fn();
    unregister.push(registerIdleMemoryTrim("cache", trim));
    unregister.push(installIdleMemoryTrim(app.attention, 1_000));

    app.set(false);
    vi.advanceTimersByTime(999);
    expect(trim).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(trim).toHaveBeenCalledTimes(1);

    // One trim per stretch away.
    vi.advanceTimersByTime(10_000);
    expect(trim).toHaveBeenCalledTimes(1);
  });

  it("does not trim when someone returns before the delay", () => {
    vi.useFakeTimers();
    const app = fakeAttention();
    const trim = vi.fn();
    unregister.push(registerIdleMemoryTrim("cache", trim));
    const uninstall = installIdleMemoryTrim(app.attention, 1_000);

    app.set(false);
    vi.advanceTimersByTime(600);
    app.set(true);
    vi.advanceTimersByTime(5_000);
    expect(trim).not.toHaveBeenCalled();

    app.set(false);
    vi.advanceTimersByTime(1_000);
    expect(trim).toHaveBeenCalledTimes(1);

    uninstall();
    expect(app.listenerCount()).toBe(0);
  });
});
