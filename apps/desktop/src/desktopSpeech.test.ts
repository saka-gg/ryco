import { EventEmitter } from "node:events";
import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import { PassThrough } from "node:stream";

import { VOICE_RECORDING_MAX_PCM_BYTES } from "@ryco/contracts/voice";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  createDesktopSpeech,
  DESKTOP_SPEECH_HELPER_EXIT,
  DesktopSpeechInputError,
  type DesktopSpeechDependencies,
  type DesktopSpeechSpawn,
  microphoneSettingsUrl,
  resolveDesktopSpeechHelperPath,
  speechAvailableState,
  speechTranscribeResult,
  validateSpeechTranscribeInput,
} from "./desktopSpeech.ts";

class FakeChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly signals: string[] = [];

  kill(signal?: NodeJS.Signals | number): boolean {
    this.signals.push(String(signal));
    setImmediate(() => this.emit("close", null, signal));
    return true;
  }

  exit(code: number, stdout = "", stderr = ""): void {
    if (stdout) this.stdout.write(stdout);
    if (stderr) this.stderr.write(stderr);
    setImmediate(() => this.emit("close", code, null));
  }
}

interface SpawnCall {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly child: FakeChild;
  /** What the recording file held when the helper started. */
  readonly recording: {
    readonly bytes: Buffer;
    readonly mode: number;
    readonly dirMode: number;
  } | null;
}

let root: string;
let helperPath: string;
let temporaryDirectory: string;
let calls: SpawnCall[];
let onSpawn: (call: SpawnCall) => void;
let logs: string[];

beforeEach(() => {
  root = FS.mkdtempSync(Path.join(OS.tmpdir(), "ryco-desktop-speech-test-"));
  helperPath = Path.join(root, "ryco-desktop-speech-helper");
  FS.writeFileSync(helperPath, "#!/bin/sh\n", { mode: 0o755 });
  temporaryDirectory = Path.join(root, "tmp");
  FS.mkdirSync(temporaryDirectory);
  calls = [];
  logs = [];
  onSpawn = (call) => {
    if (call.args[0] === "available")
      call.child.exit(0, JSON.stringify({ locales: ["de-DE", "en-US"] }));
    else call.child.exit(0, JSON.stringify({ text: "add a test for the microphone" }));
  };
});

afterEach(() => {
  FS.rmSync(root, { recursive: true, force: true });
});

const spawn: DesktopSpeechSpawn = (command, args) => {
  const child = new FakeChild();
  const file = args[0] === "transcribe" ? args[2] : undefined;
  const recording = file
    ? {
        bytes: FS.readFileSync(file),
        mode: FS.statSync(file).mode & 0o777,
        dirMode: FS.statSync(Path.dirname(file)).mode & 0o777,
      }
    : null;
  const call = { command, args, child, recording };
  calls.push(call);
  onSpawn(call);
  return child;
};

function speech(overrides: Partial<DesktopSpeechDependencies> = {}) {
  return createDesktopSpeech({
    platform: "darwin",
    systemVersion: "26.1.0",
    helperPath,
    spawn,
    temporaryDirectory,
    log: (line) => logs.push(line),
    ...overrides,
  });
}

function pcm(bytes = 3_200): Uint8Array {
  return new Uint8Array(bytes).map((_, index) => index % 251);
}

function leftoverRecordings(): string[] {
  return FS.readdirSync(temporaryDirectory);
}

describe("validateSpeechTranscribeInput", () => {
  it("accepts a well-formed request", () => {
    const input = { requestId: "a1b2-c3", pcm: pcm(), locale: "en-US" };
    expect(validateSpeechTranscribeInput(input)).toEqual({ kind: "valid", ...input });
  });

  it.each([
    ["no object", null],
    ["a missing request id", { pcm: pcm(), locale: "en-US" }],
    ["a request id with spaces", { requestId: "a b", pcm: pcm(), locale: "en-US" }],
    ["a long request id", { requestId: "a".repeat(129), pcm: pcm(), locale: "en-US" }],
    ["PCM that is not bytes", { requestId: "a", pcm: [1, 2], locale: "en-US" }],
    ["empty PCM", { requestId: "a", pcm: new Uint8Array(), locale: "en-US" }],
    ["half a sample", { requestId: "a", pcm: new Uint8Array(3), locale: "en-US" }],
    ["a locale that is not text", { requestId: "a", pcm: pcm(), locale: 1 }],
  ])("throws for %s", (_name, input) => {
    expect(() => validateSpeechTranscribeInput(input)).toThrow(DesktopSpeechInputError);
  });

  it("refuses a recording longer than any dictation", () => {
    expect(
      validateSpeechTranscribeInput({
        requestId: "a",
        pcm: new Uint8Array(VOICE_RECORDING_MAX_PCM_BYTES + 2),
        locale: "en-US",
      }),
    ).toEqual({ kind: "refused", requestId: "a", code: "too-long" });
  });

  it.each(["en_US", "e", "en-US;rm", "x".repeat(36), "en-US-a-b-c-d-e"])(
    "refuses the locale %s",
    (locale) => {
      expect(validateSpeechTranscribeInput({ requestId: "a", pcm: pcm(), locale })).toEqual({
        kind: "refused",
        requestId: "a",
        code: "unsupported-locale",
      });
    },
  );
});

describe("helper outcomes", () => {
  it("maps transcribe exit codes", () => {
    const exited = (code: number | null, stdout = "") =>
      speechTranscribeResult({ kind: "exited", code, stdout });
    expect(exited(0, '{"text":"hello"}')).toEqual({ ok: true, text: "hello" });
    expect(exited(0, "not json")).toEqual({ ok: false, code: "failed" });
    expect(exited(DESKTOP_SPEECH_HELPER_EXIT.unsupportedLocale)).toEqual({
      ok: false,
      code: "unsupported-locale",
    });
    expect(exited(DESKTOP_SPEECH_HELPER_EXIT.unavailable)).toEqual({
      ok: false,
      code: "unavailable",
    });
    expect(exited(DESKTOP_SPEECH_HELPER_EXIT.unsupportedOS)).toEqual({
      ok: false,
      code: "unavailable",
    });
    expect(exited(DESKTOP_SPEECH_HELPER_EXIT.failure)).toEqual({ ok: false, code: "failed" });
    expect(exited(DESKTOP_SPEECH_HELPER_EXIT.usage)).toEqual({ ok: false, code: "failed" });
    expect(exited(null)).toEqual({ ok: false, code: "failed" });
    expect(speechTranscribeResult({ kind: "cancelled" })).toEqual({ ok: false, code: "cancelled" });
    expect(speechTranscribeResult({ kind: "timed-out" })).toEqual({ ok: false, code: "failed" });
    expect(speechTranscribeResult({ kind: "overflowed" })).toEqual({ ok: false, code: "failed" });
    expect(speechTranscribeResult({ kind: "spawn-failed" })).toEqual({ ok: false, code: "failed" });
  });

  it("keeps only definite availability answers", () => {
    expect(
      speechAvailableState({ kind: "exited", code: 0, stdout: '{"locales":["en-US"]}' }),
    ).toEqual({ state: { available: true, locales: ["en-US"] }, definite: true });
    expect(
      speechAvailableState({
        kind: "exited",
        code: DESKTOP_SPEECH_HELPER_EXIT.unavailable,
        stdout: "",
      }),
    ).toEqual({ state: { available: false, reason: "unsupported-os" }, definite: true });
    for (const outcome of [
      { kind: "exited", code: 0, stdout: '{"locales":[]}' },
      { kind: "exited", code: 0, stdout: '{"locales":["en US"]}' },
      { kind: "exited", code: 1, stdout: "" },
      { kind: "timed-out" },
    ] as const) {
      expect(speechAvailableState(outcome)).toEqual({
        state: { available: false, reason: "failed" },
        definite: false,
      });
    }
  });
});

describe("getState", () => {
  it("is unavailable outside macOS without running anything", async () => {
    await expect(speech({ platform: "win32" }).getState()).resolves.toEqual({
      available: false,
      reason: "unsupported-platform",
    });
    expect(calls).toEqual([]);
  });

  it("does not run the helper before macOS 26", async () => {
    await expect(speech({ systemVersion: "15.6.1" }).getState()).resolves.toEqual({
      available: false,
      reason: "unsupported-os",
    });
    expect(calls).toEqual([]);
  });

  it("reports a missing helper", async () => {
    await expect(speech({ helperPath: Path.join(root, "missing") }).getState()).resolves.toEqual({
      available: false,
      reason: "helper-missing",
    });
  });

  it("asks the helper once and keeps its locales", async () => {
    const desktop = speech();
    const [first, second] = await Promise.all([desktop.getState(), desktop.getState()]);
    await desktop.getState();
    expect(first).toEqual({ available: true, locales: ["de-DE", "en-US"] });
    expect(second).toEqual(first);
    expect(calls.map((call) => [call.command, ...call.args])).toEqual([[helperPath, "available"]]);
  });

  it("asks again after a failed probe", async () => {
    onSpawn = (call) => call.child.exit(1, "", "boom");
    const desktop = speech();
    await expect(desktop.getState()).resolves.toEqual({ available: false, reason: "failed" });
    onSpawn = (call) => call.child.exit(0, '{"locales":["en-US"]}');
    await expect(desktop.getState()).resolves.toEqual({ available: true, locales: ["en-US"] });
    expect(calls).toHaveLength(2);
    expect(logs.some((line) => line.includes("code=1") && line.includes("boom"))).toBe(true);
  });

  it("kills a probe that does not answer", async () => {
    onSpawn = () => {};
    await expect(speech({ availableTimeoutMs: 10 }).getState()).resolves.toEqual({
      available: false,
      reason: "failed",
    });
    expect(calls[0]!.child.signals).toEqual(["SIGKILL"]);
  });
});

describe("transcribe", () => {
  it("hands the helper a private WAV of the recording and removes it", async () => {
    const recording = pcm();
    await expect(
      speech().transcribe({ requestId: "r1", pcm: recording, locale: "en-US" }),
    ).resolves.toEqual({ ok: true, text: "add a test for the microphone" });
    const call = calls.find((candidate) => candidate.args[0] === "transcribe")!;
    expect(call.args.slice(0, 2)).toEqual(["transcribe", "en-US"]);
    expect(call.args[2]!.startsWith(temporaryDirectory)).toBe(true);
    const wav = call.recording!;
    expect(wav.mode).toBe(0o600);
    expect(wav.dirMode).toBe(0o700);
    expect(wav.bytes.subarray(0, 4).toString("latin1")).toBe("RIFF");
    expect(wav.bytes.subarray(8, 16).toString("latin1")).toBe("WAVEfmt ");
    expect(wav.bytes.readUInt16LE(22)).toBe(1);
    expect(wav.bytes.readUInt32LE(24)).toBe(16_000);
    expect(wav.bytes.readUInt16LE(34)).toBe(16);
    expect(wav.bytes.readUInt32LE(40)).toBe(recording.byteLength);
    expect(new Uint8Array(wav.bytes.subarray(44))).toEqual(recording);
    expect(leftoverRecordings()).toEqual([]);
  });

  it("maps a helper failure and removes the recording", async () => {
    onSpawn = (call) =>
      call.args[0] === "available"
        ? call.child.exit(0, '{"locales":["en-US"]}')
        : call.child.exit(DESKTOP_SPEECH_HELPER_EXIT.unsupportedLocale, "", "no");
    await expect(
      speech().transcribe({ requestId: "r1", pcm: pcm(), locale: "fr-FR" }),
    ).resolves.toEqual({ ok: false, code: "unsupported-locale" });
    expect(leftoverRecordings()).toEqual([]);
  });

  it("refuses without running the helper where Apple Speech is unavailable", async () => {
    await expect(
      speech({ systemVersion: "15.0" }).transcribe({
        requestId: "r1",
        pcm: pcm(),
        locale: "en-US",
      }),
    ).resolves.toEqual({ ok: false, code: "unavailable" });
    await expect(
      speech().transcribe({
        requestId: "r1",
        pcm: new Uint8Array(VOICE_RECORDING_MAX_PCM_BYTES + 2),
        locale: "en-US",
      }),
    ).resolves.toEqual({ ok: false, code: "too-long" });
    expect(calls).toEqual([]);
  });

  it("cancels: kills the helper, answers cancelled and removes the recording", async () => {
    let started!: () => void;
    const running = new Promise<void>((resolve) => (started = resolve));
    onSpawn = (call) => {
      if (call.args[0] === "available") call.child.exit(0, '{"locales":["en-US"]}');
      else started();
    };
    const desktop = speech();
    const result = desktop.transcribe({ requestId: "r1", pcm: pcm(), locale: "en-US" });
    await running;
    desktop.cancel("unknown");
    desktop.cancel("r1");
    await expect(result).resolves.toEqual({ ok: false, code: "cancelled" });
    expect(calls.at(-1)!.child.signals).toEqual(["SIGKILL"]);
    expect(leftoverRecordings()).toEqual([]);
  });

  it("cancels before the helper starts", async () => {
    const desktop = speech();
    const result = desktop.transcribe({ requestId: "r1", pcm: pcm(), locale: "en-US" });
    desktop.cancel("r1");
    await expect(result).resolves.toEqual({ ok: false, code: "cancelled" });
    expect(calls.some((call) => call.args[0] === "transcribe")).toBe(false);
    expect(leftoverRecordings()).toEqual([]);
  });

  it("kills a transcription that runs too long and removes the recording", async () => {
    onSpawn = (call) => {
      if (call.args[0] === "available") call.child.exit(0, '{"locales":["en-US"]}');
    };
    await expect(
      speech({ transcribeTimeoutMs: 10 }).transcribe({
        requestId: "r1",
        pcm: pcm(),
        locale: "en-US",
      }),
    ).resolves.toEqual({ ok: false, code: "failed" });
    expect(calls.at(-1)!.child.signals).toEqual(["SIGKILL"]);
    expect(leftoverRecordings()).toEqual([]);
    expect(logs).toContain("speech helper transcribe timed out");
  });

  it("lets a new dictation cancel the one still running", async () => {
    let started!: () => void;
    const running = new Promise<void>((resolve) => (started = resolve));
    onSpawn = (call) => {
      if (call.args[0] === "available") call.child.exit(0, '{"locales":["en-US"]}');
      else if (calls.filter((candidate) => candidate.args[0] === "transcribe").length === 1)
        started();
      else call.child.exit(0, '{"text":"second"}');
    };
    const desktop = speech();
    const first = desktop.transcribe({ requestId: "r1", pcm: pcm(), locale: "en-US" });
    await running;
    const second = desktop.transcribe({ requestId: "r2", pcm: pcm(), locale: "en-US" });
    await expect(first).resolves.toEqual({ ok: false, code: "cancelled" });
    await expect(second).resolves.toEqual({ ok: true, text: "second" });
    expect(leftoverRecordings()).toEqual([]);
  });

  it("answers failed when the helper cannot start", async () => {
    const throwing: DesktopSpeechSpawn = (command, args) => {
      if (args[0] === "available") return spawn(command, args, {});
      throw new Error("EACCES");
    };
    await expect(
      speech({ spawn: throwing }).transcribe({ requestId: "r1", pcm: pcm(), locale: "en-US" }),
    ).resolves.toEqual({ ok: false, code: "failed" });
    expect(leftoverRecordings()).toEqual([]);
  });
});

describe("platform locations", () => {
  it("opens each system's microphone privacy settings", () => {
    expect(microphoneSettingsUrl("darwin")).toBe(
      "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
    );
    expect(microphoneSettingsUrl("win32")).toBe("ms-settings:privacy-microphone");
    expect(microphoneSettingsUrl("linux")).toBeNull();
  });

  it("finds the helper in Resources when packaged and in resources/ in development", () => {
    expect(
      resolveDesktopSpeechHelperPath({
        isPackaged: true,
        resourcesPath: "/Applications/Ryco.app/Contents/Resources",
        moduleDirectory: "/ignored",
      }),
    ).toBe("/Applications/Ryco.app/Contents/Resources/ryco-desktop-speech-helper");
    expect(
      resolveDesktopSpeechHelperPath({
        isPackaged: false,
        resourcesPath: "/ignored",
        moduleDirectory: "/repo/apps/desktop/dist-electron",
      }),
    ).toBe("/repo/apps/desktop/resources/ryco-desktop-speech-helper");
  });
});
