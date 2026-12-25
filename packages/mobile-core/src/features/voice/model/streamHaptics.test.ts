import { describe, expect, it } from "vite-plus/test";

import { shouldTickStreamHaptic, streamingReply } from "./streamHaptics.ts";

describe("stream haptics", () => {
  it("finds the newest reply that is still streaming", () => {
    const message = (id: string, role: string, text: string, streaming: boolean) => ({
      id,
      role,
      text,
      streaming,
    });
    expect(
      streamingReply([
        message("a", "assistant", "done", false),
        message("b", "assistant", "typing", true),
        message("c", "user", "next", false),
      ]),
    ).toEqual({ id: "b", textLength: 6 });
    expect(streamingReply([message("a", "assistant", "x", false)])).toBeNull();
  });

  it("ticks on a new stream and throttles growth of the same one", () => {
    const at = (textLength: number, id = "m") => ({ id, textLength });
    expect(shouldTickStreamHaptic({ previous: null, latest: at(1), lastTickAt: 0, now: 0 })).toBe(
      true,
    );
    expect(
      shouldTickStreamHaptic({ previous: at(1), latest: at(5), lastTickAt: 1_000, now: 1_100 }),
    ).toBe(false);
    expect(
      shouldTickStreamHaptic({ previous: at(1), latest: at(5), lastTickAt: 1_000, now: 1_320 }),
    ).toBe(true);
    expect(
      shouldTickStreamHaptic({ previous: at(5), latest: at(5), lastTickAt: 0, now: 9_999 }),
    ).toBe(false);
    expect(shouldTickStreamHaptic({ previous: at(5), latest: null, lastTickAt: 0, now: 0 })).toBe(
      false,
    );
  });
});
