import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  handOffComposerText,
  registerComposerTextReader,
  resetComposerDraftHandoffForTests,
  takeHandedOffComposerText,
} from "./composerDraftHandoff";

describe("composerDraftHandoff", () => {
  afterEach(resetComposerDraftHandoffForTests);

  it("hands the open original's unsent text to the moved thread, once", () => {
    const stop = registerComposerTextReader("laptop:t1", () => "half a thought");
    expect(handOffComposerText("laptop:t1", "studio:t9")).toBe(true);
    stop();
    expect(takeHandedOffComposerText("studio:t9")).toBe("half a thought");
    expect(takeHandedOffComposerText("studio:t9")).toBeNull();
  });

  it("hands nothing without an open screen or with blank text", () => {
    expect(handOffComposerText("laptop:t1", "studio:t9")).toBe(false);
    registerComposerTextReader("laptop:t1", () => "   ");
    expect(handOffComposerText("laptop:t1", "studio:t9")).toBe(false);
    expect(takeHandedOffComposerText("studio:t9")).toBeNull();
  });

  it("returns an unclaimed draft if the transfer fails before the moved screen mounts", () => {
    const stop = registerComposerTextReader("laptop:t1", () => "half a thought");
    handOffComposerText("laptop:t1", "studio:t9");
    stop();
    expect(handOffComposerText("studio:t9", "laptop:t1")).toBe(true);
    expect(takeHandedOffComposerText("laptop:t1")).toBe("half a thought");
    expect(takeHandedOffComposerText("studio:t9")).toBeNull();
  });

  it("returns the latest text typed while files were arriving, including deliberate deletion", () => {
    registerComposerTextReader("laptop:t1", () => "initial");
    for (const edit of ["edited on the other machine", ""]) {
      handOffComposerText("laptop:t1", "studio:t9");
      expect(takeHandedOffComposerText("studio:t9")).toBe("initial");
      const stop = registerComposerTextReader("studio:t9", () => edit);
      handOffComposerText("studio:t9", "laptop:t1");
      expect(takeHandedOffComposerText("laptop:t1")).toBe(edit || null);
      stop();
    }
  });

  it("keeps the first text handed to a thread, and a replaced reader's unregister is a no-op", () => {
    const stopFirst = registerComposerTextReader("laptop:t1", () => "first");
    registerComposerTextReader("laptop:t1", () => "second");
    stopFirst();
    expect(handOffComposerText("laptop:t1", "studio:t9")).toBe(true);
    registerComposerTextReader("laptop:t2", () => "other");
    expect(handOffComposerText("laptop:t2", "studio:t9")).toBe(false);
    expect(takeHandedOffComposerText("studio:t9")).toBe("second");
  });
});
