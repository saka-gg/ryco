import type { TimelineEntry } from "@ryco/client-runtime/state/session";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("expo-haptics", () => ({ selectionAsync: vi.fn(async () => {}) }));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => true }));

import { latestStreamingAssistantMessage } from "./threadStreamHaptics";

function message(id: string, role: "user" | "assistant", text: string, streaming: boolean) {
  return {
    id,
    kind: "message",
    createdAt: "2026-11-07T10:00:00.000Z",
    message: { id, role, text, streaming, createdAt: "2026-11-07T10:00:00.000Z" },
  } as unknown as TimelineEntry;
}

describe("thread stream haptics", () => {
  it("finds the newest streaming assistant reply", () => {
    expect(
      latestStreamingAssistantMessage([
        message("a", "assistant", "done", false),
        message("b", "assistant", "typing", true),
        message("c", "user", "next", false),
      ]),
    ).toEqual({ id: "b", textLength: 6 });
    expect(latestStreamingAssistantMessage([message("a", "assistant", "x", false)])).toBeNull();
  });
});
