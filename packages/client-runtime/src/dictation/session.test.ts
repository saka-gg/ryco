import { describe, expect, it } from "vite-plus/test";

import type { DictationAnchor } from "./model.ts";
import {
  createDictationBinding,
  createDictationController,
  type DictationEngine,
  type DictationEngineEvents,
} from "./session.ts";

function fakeEngine() {
  const runs: Array<{
    events: DictationEngineEvents;
    finished: boolean;
    cancelled: boolean;
  }> = [];
  const engine: DictationEngine = {
    surface: "browser",
    provider: null,
    start: (events) => {
      const run = { events, finished: false, cancelled: false };
      runs.push(run);
      return {
        finish: () => {
          run.finished = true;
        },
        cancel: () => {
          run.cancelled = true;
        },
      };
    },
  };
  return { engine, runs };
}

function fakeDraft(initial: DictationAnchor) {
  let anchor = initial;
  const writes: Array<{ text: string; cursor: number }> = [];
  return {
    writes,
    set: (next: DictationAnchor) => {
      anchor = next;
    },
    draft: {
      read: () => anchor,
      write: (draft: { readonly text: string; readonly cursor: number }) => {
        writes.push(draft);
        anchor = { text: draft.text, start: draft.cursor, end: draft.cursor };
      },
    },
  };
}

describe("createDictationController", () => {
  it("streams results into the draft at the caret and finishes idle", () => {
    const { engine, runs } = fakeEngine();
    const draft = fakeDraft({ text: "Please now", start: 6, end: 6 });
    const levels: Array<ReadonlyArray<number>> = [];
    const controller = createDictationController({
      resolveEngine: () => ({ ok: true, engine }),
      draft: draft.draft,
      onLevels: (next) => levels.push(next),
      now: () => 1_000,
    });
    controller.start();
    expect(controller.getSnapshot().state.phase).toBe("preparing");
    runs[0]!.events.onListening();
    expect(controller.getSnapshot()).toEqual({
      state: { phase: "listening", error: null, errorAction: null },
      startedAt: 1_000,
    });
    runs[0]!.events.onLevel(0.5);
    expect(levels.at(-1)).toEqual([0.5]);
    runs[0]!.events.onResult({ text: "fix", isFinal: false });
    runs[0]!.events.onResult({ text: "fix it", isFinal: true });
    expect(draft.writes.at(-1)).toEqual({ text: "Please fix it now", cursor: 13 });
    controller.finish();
    expect(runs[0]!.finished).toBe(true);
    expect(controller.getSnapshot().state.phase).toBe("finishing");
    runs[0]!.events.onEnd();
    expect(controller.getSnapshot().state.phase).toBe("idle");
    expect(levels.at(-1)).toEqual([]);
  });

  it("anchors a batch transcript at the caret when it arrives", () => {
    const { engine, runs } = fakeEngine();
    const draft = fakeDraft({ text: "", start: 0, end: 0 });
    const controller = createDictationController({
      resolveEngine: () => ({ ok: true, engine }),
      draft: draft.draft,
    });
    controller.start();
    runs[0]!.events.onListening();
    // Typed while recording.
    draft.set({ text: "Typed meanwhile.", start: 16, end: 16 });
    controller.finish();
    runs[0]!.events.onResult({ text: "Then spoken.", isFinal: true });
    runs[0]!.events.onEnd();
    expect(draft.writes.at(-1)).toEqual({ text: "Typed meanwhile. Then spoken.", cursor: 29 });
  });

  it("cancel restores the draft and ignores the old run's late events", () => {
    const { engine, runs } = fakeEngine();
    const draft = fakeDraft({ text: "keep", start: 4, end: 4 });
    const controller = createDictationController({
      resolveEngine: () => ({ ok: true, engine }),
      draft: draft.draft,
    });
    controller.start();
    runs[0]!.events.onListening();
    runs[0]!.events.onResult({ text: "words", isFinal: false });
    expect(draft.writes.at(-1)?.text).toBe("keep words");
    controller.cancel();
    expect(runs[0]!.cancelled).toBe(true);
    expect(draft.writes.at(-1)).toEqual({ text: "keep", cursor: 4 });
    runs[0]!.events.onResult({ text: "late", isFinal: true });
    runs[0]!.events.onError("network");
    expect(draft.writes.at(-1)).toEqual({ text: "keep", cursor: 4 });
    expect(controller.getSnapshot().state.phase).toBe("idle");
  });

  it("shows described errors until dismissed and stays quiet for silence", () => {
    const { engine, runs } = fakeEngine();
    const controller = createDictationController({
      resolveEngine: () => ({ ok: true, engine }),
      draft: fakeDraft({ text: "", start: 0, end: 0 }).draft,
    });
    controller.start();
    runs[0]!.events.onError("not-allowed");
    runs[0]!.events.onEnd();
    expect(controller.getSnapshot().state).toEqual({
      phase: "error",
      error: "Allow microphone access for this site in your browser to dictate.",
      errorAction: null,
    });
    controller.dismissError();
    controller.start();
    runs[1]!.events.onError("no-speech");
    runs[1]!.events.onEnd();
    expect(controller.getSnapshot().state.phase).toBe("idle");
  });

  it("explains a missing engine without starting", () => {
    const controller = createDictationController({
      resolveEngine: () => ({ ok: false, code: "unsupported", surface: "desktop" }),
      draft: fakeDraft({ text: "", start: 0, end: 0 }).draft,
    });
    controller.start();
    expect(controller.getSnapshot().state.errorAction).toBe("voice-settings");
  });

  it("starting in a second composer cancels the first", () => {
    const { engine, runs } = fakeEngine();
    const first = createDictationController({
      resolveEngine: () => ({ ok: true, engine }),
      draft: fakeDraft({ text: "", start: 0, end: 0 }).draft,
    });
    const second = createDictationController({
      resolveEngine: () => ({ ok: true, engine }),
      draft: fakeDraft({ text: "", start: 0, end: 0 }).draft,
    });
    first.start();
    second.start();
    expect(runs[0]!.cancelled).toBe(true);
    expect(first.getSnapshot().state.phase).toBe("idle");
    expect(second.getSnapshot().state.phase).toBe("preparing");
    second.dispose();
  });
});

describe("createDictationBinding", () => {
  it("reads, writes and resolves with the props bound last, and keeps the level history", () => {
    const { engine, runs } = fakeEngine();
    const first = fakeDraft({ text: "old", start: 3, end: 3 });
    const second = fakeDraft({ text: "Hi ", start: 3, end: 3 });
    const resolvedFor: string[] = [];
    const binding = createDictationBinding(
      { name: "first", draft: first.draft },
      {
        resolveEngine: (input) => {
          resolvedFor.push(input.name);
          return { ok: true, engine };
        },
        readDraft: (input) => input.draft.read(),
        writeDraft: (input, draft) => input.draft.write(draft),
      },
    );
    binding.bind({ name: "second", draft: second.draft });
    binding.controller.start();
    runs[0]!.events.onListening();
    runs[0]!.events.onLevel(0.25);
    runs[0]!.events.onResult({ text: "there", isFinal: true });
    expect(resolvedFor).toEqual(["second"]);
    expect(first.writes).toEqual([]);
    expect(second.writes.at(-1)).toEqual({ text: "Hi there", cursor: 8 });
    expect(binding.levels.current).toEqual([0.25]);
    binding.controller.dispose();
  });
});
