import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { HERE, message, startThreadHost } from "../../../test/support/threadHost.ts";
import { createReplyReader } from "./reader.ts";
import { streamTicksTopic } from "./streamTicks.ts";

let host: ReturnType<typeof startThreadHost>;
beforeEach(() => {
  host = startThreadHost();
});
afterEach(() => {
  host.dispose();
  vi.restoreAllMocks();
});

const LONG = `${"word ".repeat(40).trim()}.`;

describe("reading a reply aloud", () => {
  const open = () => {
    const reader = createReplyReader(host.core);
    const state = () => reader.source.read().state;
    return { reader, state };
  };

  it("says a reply's words piece by piece, without its markdown and code", async () => {
    host.sync({
      messages: [
        message(
          "m1",
          "assistant",
          `## Done\n\nSee [the PR](https://x.test/1).\n\n\`\`\`ts\na()\n\`\`\``,
        ),
      ],
    });
    const { reader, state } = open();
    await reader.toggle(HERE, "m1");
    expect(state().reply).toMatchObject({ messageId: "m1", phase: "speaking", progress: 0 });
    const first = state().utterance!;
    expect(first).toMatchObject({ text: "Done", rate: 0.5, voice: null, isPaused: false });
    reader.utteranceEnded(first.id, true);
    const second = state().utterance!;
    expect(second.text).toBe("See the PR.");
    expect(state().reply?.sample).toBe("Done See the PR.");
    // A late answer about the first piece changes nothing.
    reader.utteranceEnded(first.id, true);
    expect(state().utterance).toEqual(second);
    reader.utteranceEnded(second.id, true);
    expect(state()).toMatchObject({ reply: null, utterance: null, error: null });
  });

  it("reads the last finished reply when none is named", async () => {
    host.sync({
      messages: [
        message("m1", "assistant", "First."),
        message("m2", "assistant", "Second."),
        message("m3", "user", "Next"),
        message("m4", "assistant", "Not fin", { streaming: true }),
      ],
    });
    const { reader, state } = open();
    await reader.toggle(HERE, null);
    expect(state().reply?.messageId).toBe("m2");
    await reader.toggle(HERE, "m1");
    expect(state()).toMatchObject({ reply: { messageId: "m1" }, utterance: { text: "First." } });
    await reader.toggle(HERE, "m1");
    expect(state()).toMatchObject({ reply: null, utterance: null });
  });

  it("pauses, and changes the speed of what it says and of the setting", async () => {
    host.sync({ messages: [message("m1", "assistant", "Hello there.")] });
    const { reader, state } = open();
    await reader.toggle(HERE, "m1");
    reader.pause();
    expect(state()).toMatchObject({ reply: { phase: "paused" }, utterance: { isPaused: true } });
    reader.resume();
    const { id } = state().utterance!;
    reader.setRate(1.5);
    expect(state().utterance).toMatchObject({ text: "Hello there.", rate: 0.75 });
    expect(state().utterance?.id).not.toBe(id);
    expect(state().rates.find(({ isSelected }) => isSelected)?.rate).toBe(1.5);
    expect(host.core.preferences.readAloudSettingsOf().rate).toBe(1.5);
  });

  it("pauses when the app leaves the screen, as when the phone is locked, and stays so", async () => {
    const phases = new Set<(event: "background" | "foreground") => void>();
    vi.spyOn(host.core.platform.appLifecycle, "subscribe").mockImplementation((listener) => {
      phases.add(listener);
      return () => phases.delete(listener);
    });
    const enter = (phase: "background" | "foreground") =>
      phases.forEach((listener) => listener(phase));
    host.sync({ messages: [message("m1", "assistant", "Hello there.")] });
    const { reader, state } = open();
    await reader.toggle(HERE, "m1");
    enter("background");
    expect(state()).toMatchObject({ reply: { phase: "paused" }, utterance: { isPaused: true } });
    enter("foreground");
    expect(state().reply?.phase).toBe("paused");
  });

  it("goes on after a call only when the call was what paused it", async () => {
    host.sync({ messages: [message("m1", "assistant", "Hello there.")] });
    const { reader, state } = open();
    await reader.toggle(HERE, "m1");
    reader.audioChanged({ type: "interruptionBegan" });
    expect(state().reply?.phase).toBe("paused");
    reader.audioChanged({ type: "interruptionEnded", shouldResume: true });
    expect(state().reply?.phase).toBe("speaking");
    reader.audioChanged({ type: "routeLost" });
    reader.audioChanged({ type: "interruptionEnded", shouldResume: true });
    expect(state().reply?.phase).toBe("paused");
  });

  it("stops with its chat, and says when there is nothing to say", async () => {
    host.sync({
      messages: [message("m1", "assistant", LONG), message("m2", "assistant", "```\na()\n```")],
    });
    const { reader, state } = open();
    await reader.toggle(HERE, "m1");
    reader.stopInChat({ ...HERE, threadId: "thread-2" });
    expect(state().reply).not.toBeNull();
    reader.stopInChat(HERE);
    expect(state()).toMatchObject({ reply: null, utterance: null });
    await expect(reader.toggle(HERE, "m2")).rejects.toMatchObject({ code: "nothing-to-read" });
    expect(state().reply).toBeNull();
  });

  it("stops when sharing mode hides its chat, and reads nothing of a hidden one", async () => {
    host.sync({
      tags: ["private"],
      messages: [message("m1", "assistant", "Hello there.")],
    });
    host.core.preferences.updatePreferences({ privateThreadTags: ["private"] });
    const { reader, state } = open();
    await reader.toggle(HERE, "m1");
    expect(state().reply).not.toBeNull();
    host.core.settings.sharingMode.setCaptured(true);
    expect(state()).toMatchObject({ reply: null, utterance: null });
    await expect(reader.toggle(HERE, "m1")).rejects.toMatchObject({ code: "nothing-to-read" });
    host.core.settings.sharingMode.showAnyway(HERE);
    await reader.toggle(HERE, "m1");
    expect(state().reply?.phase).toBe("speaking");
  });

  it("does not talk while somebody dictates, and says when the phone cannot speak", async () => {
    host.sync({ messages: [message("m1", "assistant", "Hello there.")] });
    const { reader, state } = open();
    reader.yieldTo(() => true);
    await expect(reader.toggle(HERE, "m1")).rejects.toMatchObject({ code: "dictating" });
    reader.yieldTo(() => false);
    await reader.toggle(HERE, "m1");
    reader.utteranceEnded(state().utterance!.id, false);
    expect(state()).toMatchObject({ reply: null, utterance: null });
    expect(state().error).toContain("could not read");
  });
});

describe("the feel of an arriving reply", () => {
  it("ticks as the reply grows, not for what was there, and follows the setting", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 10_000 });
    const reply = (text: string) =>
      host.sync({ messages: [message("m1", "assistant", text, { streaming: true })] });
    reply("Hel");
    let isDictating = false;
    const source = streamTicksTopic(host.core, HERE, () => isDictating);
    const stop = source.subscribe(() => undefined);
    const count = () => source.read().state.count;
    reply("Hello");
    expect(count()).toBe(1);
    reply("Hello th");
    expect(count()).toBe(1);
    vi.setSystemTime(10_400);
    reply("Hello there");
    expect(count()).toBe(2);
    isDictating = true;
    vi.setSystemTime(10_800);
    reply("Hello there, dear");
    expect(count()).toBe(2);
    isDictating = false;
    host.core.preferences.updatePreferences({ streamHaptics: false });
    vi.setSystemTime(11_200);
    reply("Hello there, dear reader");
    expect(count()).toBe(2);
    stop();
    vi.useRealTimers();
  });
});
