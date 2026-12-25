import { describe, expect, it } from "vite-plus/test";

import type { DictationEvent } from "./contract.ts";
import { createDictation } from "./dictation.ts";

const CHAT = { environmentId: "environment-1", threadId: "thread-1" };
const OTHER = { environmentId: "environment-1", threadId: "thread-2" };

function start(text = "Fix the build", caret = text.length) {
  let stoppedReading = 0;
  const dictation = createDictation({ onStart: () => (stoppedReading += 1) });
  dictation.start(CHAT, { text, start: caret, end: caret });
  const state = (chat = CHAT) => dictation.source(chat).read().state;
  const run = state().run!;
  const say = (event: DictationEvent["event"]) => dictation.report({ run, event });
  return { dictation, state, run, say, stoppedReading: () => stoppedReading };
}

describe("dictation", () => {
  it("puts what was said at the caret, piece by piece, and ends idle", () => {
    const { dictation, state, say, stoppedReading } = start("Fix now", 3);
    expect(stoppedReading()).toBe(1);
    expect(state()).toMatchObject({ phase: "preparing", draft: null });
    say({ kind: "listening" });
    say({ kind: "heard", text: "the build", isFinal: false });
    expect(state()).toMatchObject({
      phase: "listening",
      draft: { text: "Fix the build now", cursor: 13 },
    });
    say({ kind: "heard", text: "the build", isFinal: true });
    say({ kind: "heard", text: " and test it", isFinal: false });
    expect(state().draft?.text).toBe("Fix the build and test it now");
    dictation.end(CHAT, "finish");
    expect(state()).toMatchObject({ phase: "finishing", message: "Finishing…" });
    // The last words arrive after the microphone closed.
    say({ kind: "heard", text: " and test it twice", isFinal: true });
    say({ kind: "ended" });
    expect(state()).toMatchObject({
      phase: "idle",
      run: null,
      draft: { text: "Fix the build and test it twice now" },
    });
    expect(dictation.isActive()).toBe(false);
  });

  it("gives the text back when it is cancelled", () => {
    const { dictation, state, say } = start();
    say({ kind: "listening" });
    say({ kind: "heard", text: "please", isFinal: false });
    dictation.end(CHAT, "cancel");
    expect(state()).toMatchObject({ phase: "idle", run: null, draft: { text: "Fix the build" } });
  });

  it("writes nothing more once the reader types", () => {
    const { dictation, state, say } = start();
    say({ kind: "listening" });
    say({ kind: "heard", text: "please", isFinal: false });
    const { draft } = state();
    dictation.end(CHAT, "keep");
    say({ kind: "heard", text: "please do", isFinal: true });
    expect(state()).toMatchObject({ phase: "idle", run: null, draft });
  });

  it("says why it cannot, with the way to Settings, until dismissed", () => {
    const { dictation, state, say } = start();
    say({ kind: "failed", reason: "not-allowed" });
    say({ kind: "ended" });
    expect(state()).toMatchObject({ phase: "error", run: null, settingsLabel: "Open Settings" });
    expect(state().message).toContain("microphone");
    dictation.end(CHAT, "dismiss");
    expect(state().phase).toBe("idle");
  });

  it("says nothing when nothing was said", () => {
    const { state, say } = start();
    say({ kind: "failed", reason: "no-speech" });
    say({ kind: "ended" });
    expect(state()).toMatchObject({ phase: "idle", run: null });
  });

  it("listens for the keyboard's language first, and only for one the phone knows", () => {
    const { dictation, state, run } = start();
    expect(dictation.chooseLanguage(run, ["de-DE", "en-US"], ["de-DE", "en-US"])).toBe("de-DE");
    expect(dictation.chooseLanguage(run, ["ja-JP"], ["en-US"])).toBe("en-US");
    expect(dictation.chooseLanguage(run, ["de-DE"], [])).toBeNull();
    expect(state()).toMatchObject({ phase: "error", run: null });
  });

  it("moves to another chat's composer", () => {
    const { dictation, state, run } = start();
    dictation.start(OTHER, { text: "", start: 0, end: 0 });
    expect(state()).toMatchObject({ phase: "idle", run: null });
    dictation.report({ run, event: { kind: "heard", text: "late", isFinal: true } });
    expect(state(OTHER)).toMatchObject({ phase: "preparing", draft: null });
  });
});
