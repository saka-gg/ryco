import { createReadAloudPlayer } from "@ryco/client-runtime/read-aloud";
import { describe, expect, it } from "vite-plus/test";

import {
  avSpeechRate,
  bindReadAloudSystemEvents,
  createNativeReadAloudEngine,
  orderReadAloudVoices,
  type AppStateStatusLike,
  type NativeAudioEvent,
  type NativeReadAloudVoice,
  type NativeUtteranceEvent,
  type RycoReadAloudNativeModule,
} from "./nativeReadAloud.ts";

/** The native module as JavaScript sees it, with the events iOS would send. */
function fakeNative() {
  const utteranceListeners = new Set<(event: NativeUtteranceEvent) => void>();
  const audioListeners = new Set<(event: NativeAudioEvent) => void>();
  const calls: string[] = [];
  const spoken: Array<{ id: string; text: string; rate: number; voice: string | null }> = [];
  const native: Pick<
    RycoReadAloudNativeModule,
    "speak" | "pause" | "resume" | "stop" | "addListener"
  > = {
    speak: (id, text, rate, voice) => {
      calls.push(`speak ${text}`);
      spoken.push({ id, text, rate, voice });
    },
    pause: () => calls.push("pause"),
    resume: () => calls.push("resume"),
    stop: () => calls.push("stop"),
    addListener: ((event: string, listener: (payload: never) => void) => {
      const listeners = (event === "onUtterance" ? utteranceListeners : audioListeners) as Set<
        (payload: never) => void
      >;
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    }) as RycoReadAloudNativeModule["addListener"],
  };
  return {
    native,
    calls,
    spoken,
    utterance(event: NativeUtteranceEvent) {
      for (const listener of utteranceListeners) listener(event);
    },
    audio(event: NativeAudioEvent) {
      for (const listener of audioListeners) listener(event);
    },
    audioListenerCount: () => audioListeners.size,
  };
}

function fakeAppState(initial: AppStateStatusLike = "active") {
  let state = initial;
  const listeners = new Set<(state: AppStateStatusLike) => void>();
  return {
    appState: {
      current: () => state,
      subscribe: (listener: (state: AppStateStatusLike) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    set(next: AppStateStatusLike) {
      state = next;
      for (const listener of listeners) listener(next);
    },
  };
}

function setup(options: { readonly appState?: AppStateStatusLike } = {}) {
  const fake = fakeNative();
  const app = fakeAppState(options.appState);
  const player = createReadAloudPlayer({
    engine: createNativeReadAloudEngine(fake.native),
    settings: () => ({ rate: 1, voice: "" }),
  });
  const unbind = bindReadAloudSystemEvents({ player, native: fake.native, appState: app.appState });
  return { ...fake, app, player, unbind };
}

describe("avSpeechRate", () => {
  it("maps normal speed to iOS's default rate and scales toward its bounds", () => {
    expect(avSpeechRate(1)).toBe(0.5);
    expect(avSpeechRate(0.5)).toBe(0.25);
    expect(avSpeechRate(0.75)).toBe(0.375);
    expect(avSpeechRate(1.5)).toBe(0.75);
    expect(avSpeechRate(2)).toBe(1);
  });

  it("clamps to web's range and reads a broken value as normal", () => {
    expect(avSpeechRate(9)).toBe(1);
    expect(avSpeechRate(0)).toBe(0.25);
    expect(avSpeechRate(Number.NaN)).toBe(0.5);
  });
});

describe("the native read-aloud engine", () => {
  it("gives each utterance its own id and reacts only to its own events", () => {
    const { native, spoken, calls, utterance } = fakeNative();
    const player = createReadAloudPlayer({
      engine: createNativeReadAloudEngine(native),
      settings: () => ({ rate: 1.5, voice: "com.apple.voice.Zoe" }),
    });
    player.play("m1", ["a", "b"]);
    expect(spoken[0]).toMatchObject({ text: "a", rate: 0.75, voice: "com.apple.voice.Zoe" });
    // A late or foreign event does nothing.
    utterance({ id: "elsewhere", state: "finished" });
    expect(player.getSnapshot().segment).toBe(0);
    utterance({ id: spoken[0]!.id, state: "finished" });
    expect(spoken.map((entry) => entry.text)).toEqual(["a", "b"]);
    expect(spoken[1]!.id).not.toBe(spoken[0]!.id);
    // The finished segment's id cannot move playback a second time.
    utterance({ id: spoken[0]!.id, state: "finished" });
    expect(player.getSnapshot().segment).toBe(1);
    expect(calls).not.toContain("stop");
  });

  it("stops without calling back when the player cancels, and reports failures", () => {
    const { native, spoken, calls, utterance } = fakeNative();
    const player = createReadAloudPlayer({
      engine: createNativeReadAloudEngine(native),
      settings: () => ({ rate: 1, voice: "" }),
    });
    player.play("m1", ["a", "b"]);
    expect(spoken[0]!.voice).toBeNull();
    player.play("m2", ["c"]);
    expect(calls).toEqual(["speak a", "stop", "speak c"]);
    // The cancelled utterance's own events change nothing.
    utterance({ id: spoken[0]!.id, state: "cancelled" });
    utterance({ id: spoken[0]!.id, state: "finished" });
    expect(player.getSnapshot()).toMatchObject({ key: "m2", status: "speaking", segment: 0 });

    utterance({ id: spoken[1]!.id, state: "failed", message: "busy" });
    expect(player.getSnapshot()).toMatchObject({ status: "idle", key: null });
    expect(player.getSnapshot().error).not.toBeNull();
  });

  it("fails the reply when the native call throws", async () => {
    const fake = fakeNative();
    const player = createReadAloudPlayer({
      engine: createNativeReadAloudEngine({
        ...fake.native,
        speak: () => {
          throw new Error("no module");
        },
      }),
      settings: () => ({ rate: 1, voice: "" }),
    });
    player.play("m1", ["a"]);
    await Promise.resolve();
    expect(player.getSnapshot().status).toBe("idle");
    expect(player.getSnapshot().error).not.toBeNull();
  });
});

describe("read aloud and iOS audio events", () => {
  it("pauses for an interruption and resumes when iOS says it may", () => {
    const { player, audio, calls } = setup();
    player.play("m1", ["a"]);
    audio({ type: "interruptionBegan" });
    expect(player.getSnapshot().status).toBe("paused");
    audio({ type: "interruptionEnded", shouldResume: true });
    expect(player.getSnapshot().status).toBe("speaking");
    expect(calls).toEqual(["speak a", "pause", "resume"]);
  });

  it("stays paused when iOS does not say to resume", () => {
    const { player, audio } = setup();
    player.play("m1", ["a"]);
    audio({ type: "interruptionBegan" });
    audio({ type: "interruptionEnded", shouldResume: false });
    expect(player.getSnapshot().status).toBe("paused");
    // A later interruption's end does not resume what the earlier one left paused.
    audio({ type: "interruptionEnded", shouldResume: true });
    expect(player.getSnapshot().status).toBe("paused");
  });

  it("does not resume a reply the person paused", () => {
    const { player, audio } = setup();
    player.play("m1", ["a"]);
    player.pause();
    audio({ type: "interruptionBegan" });
    audio({ type: "interruptionEnded", shouldResume: true });
    expect(player.getSnapshot().status).toBe("paused");
  });

  it("forgets the interruption once the person resumes, stops or switches replies", () => {
    const { player, audio } = setup();
    player.play("m1", ["a"]);
    audio({ type: "interruptionBegan" });
    player.resume();
    player.pause();
    audio({ type: "interruptionEnded", shouldResume: true });
    expect(player.getSnapshot().status).toBe("paused");

    audio({ type: "interruptionBegan" });
    player.stop();
    audio({ type: "interruptionEnded", shouldResume: true });
    expect(player.getSnapshot().status).toBe("idle");
  });

  it("pauses for unplugged headphones and leaves resuming to the person", () => {
    const { player, audio } = setup();
    player.play("m1", ["a"]);
    audio({ type: "routeLost" });
    expect(player.getSnapshot().status).toBe("paused");
    audio({ type: "interruptionEnded", shouldResume: true });
    expect(player.getSnapshot().status).toBe("paused");
  });

  it("pauses when the app goes to the background and does not resume there", () => {
    const { player, audio, app } = setup();
    player.play("m1", ["a"]);
    app.set("inactive");
    expect(player.getSnapshot().status).toBe("speaking");
    app.set("background");
    expect(player.getSnapshot().status).toBe("paused");
    app.set("active");
    expect(player.getSnapshot().status).toBe("paused");

    player.resume();
    audio({ type: "interruptionBegan" });
    app.set("background");
    audio({ type: "interruptionEnded", shouldResume: true });
    expect(player.getSnapshot().status).toBe("paused");
  });

  it("does nothing while idle, and stops listening when unbound", () => {
    const { player, audio, app, calls, unbind, audioListenerCount } = setup();
    audio({ type: "interruptionBegan" });
    audio({ type: "routeLost" });
    app.set("background");
    expect(player.getSnapshot().status).toBe("idle");
    expect(calls).toEqual([]);
    unbind();
    expect(audioListenerCount()).toBe(0);
  });
});

describe("orderReadAloudVoices", () => {
  const voice = (
    identifier: string,
    language: string,
    languageName: string,
    quality: NativeReadAloudVoice["quality"],
  ): NativeReadAloudVoice => ({ identifier, name: identifier, language, languageName, quality });

  it("lists the app language first, then by language, best quality first", () => {
    const ordered = orderReadAloudVoices(
      [
        voice("Anna", "de-DE", "German (Germany)", "default"),
        voice("Zoe", "en-US", "English (United States)", "premium"),
        voice("Amelie", "fr-CA", "French (Canada)", "default"),
        voice("Petra", "de-DE", "German (Germany)", "enhanced"),
        voice("Alex", "en-US", "English (United States)", "default"),
      ],
      "de-CH",
    );
    expect(ordered.map((entry) => entry.identifier)).toEqual([
      "Petra",
      "Anna",
      "Zoe",
      "Alex",
      "Amelie",
    ]);
  });
});
