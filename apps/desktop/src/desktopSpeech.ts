import type * as ChildProcess from "node:child_process";
import * as FS from "node:fs/promises";
import * as Path from "node:path";

import type { DesktopSpeechState, DesktopSpeechTranscribeResult } from "@ryco/contracts";
import { VOICE_RECORDING_MAX_PCM_BYTES } from "@ryco/contracts/voice";
import { pcm16ToWav } from "@ryco/shared/voicePcm";

/**
 * Dictation with Apple Speech on this Mac (`DesktopBridge.speech`).
 *
 * The renderer records 16 kHz mono 16-bit PCM and hands the finished
 * recording to main, which writes it as a WAV file into a private temporary
 * directory and runs `ryco-desktop-speech-helper` (SpeechAnalyzer, macOS 26 or
 * later) on it. The file is removed however the run ends.
 *
 * One transcription at a time: a new one cancels the one still running, which
 * answers `cancelled`. The person started another dictation, so the earlier
 * one no longer matters, and a stuck run (a slow first model download) never
 * blocks the next.
 */

export const DESKTOP_SPEECH_HELPER_FILE_NAME = "ryco-desktop-speech-helper";
/** Includes the first use of a locale, which downloads its model. */
export const DESKTOP_SPEECH_TRANSCRIBE_TIMEOUT_MS = 3 * 60_000;
export const DESKTOP_SPEECH_AVAILABLE_TIMEOUT_MS = 15_000;
/** SpeechAnalyzer's first macOS. */
const MINIMUM_MACOS_MAJOR = 26;
const MAXIMUM_STDOUT_BYTES = 1024 * 1024;
const MAXIMUM_STDERR_BYTES = 4 * 1024;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;
/** A BCP 47 tag such as `en-US` or `zh-Hant-TW`. */
const LOCALE_PATTERN = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8}){0,4}$/;
const MAXIMUM_LOCALE_LENGTH = 35;

/** The helper's exit codes (`RycoDesktopSpeechHelper.swift`). */
export const DESKTOP_SPEECH_HELPER_EXIT = {
  ok: 0,
  failure: 1,
  unsupportedLocale: 2,
  unavailable: 3,
  unsupportedOS: 4,
  usage: 64,
} as const;

/** What desktop main uses of a spawned helper process; `ChildProcess` is one. */
export interface DesktopSpeechChild {
  readonly stdout: NodeJS.ReadableStream | null;
  readonly stderr: NodeJS.ReadableStream | null;
  kill(signal: NodeJS.Signals): boolean;
  once(event: "error", listener: (error: Error) => void): unknown;
  once(event: "close", listener: (code: number | null) => void): unknown;
}

/** The part of `child_process.spawn` the speech helper needs; tests pass a fake. */
export type DesktopSpeechSpawn = (
  command: string,
  args: ReadonlyArray<string>,
  options: ChildProcess.SpawnOptions,
) => DesktopSpeechChild;

export interface DesktopSpeechDependencies {
  readonly platform: NodeJS.Platform;
  /** `process.getSystemVersion()`, such as `26.1.0`. */
  readonly systemVersion: string;
  readonly helperPath: string;
  readonly spawn: DesktopSpeechSpawn;
  /** Where the private recording directories go (`os.tmpdir()`). */
  readonly temporaryDirectory: string;
  readonly log: (message: string) => void;
  readonly transcribeTimeoutMs?: number;
  readonly availableTimeoutMs?: number;
}

export interface DesktopSpeech {
  readonly getState: () => Promise<DesktopSpeechState>;
  /** Renderer input is validated here; malformed input throws. */
  readonly transcribe: (raw: unknown) => Promise<DesktopSpeechTranscribeResult>;
  /** Unknown ids are ignored. */
  readonly cancel: (raw: unknown) => void;
}

export class DesktopSpeechInputError extends Error {
  constructor() {
    super("Invalid speech request.");
    this.name = "DesktopSpeechInputError";
  }
}

export type ValidatedSpeechInput =
  | {
      readonly kind: "valid";
      readonly requestId: string;
      readonly pcm: Uint8Array;
      readonly locale: string;
    }
  | {
      readonly kind: "refused";
      readonly requestId: string;
      readonly code: "too-long" | "unsupported-locale";
    };

/** Checks a transcription request from the renderer; throws for one no renderer should send. */
export function validateSpeechTranscribeInput(raw: unknown): ValidatedSpeechInput {
  if (typeof raw !== "object" || raw === null) throw new DesktopSpeechInputError();
  const { requestId, pcm, locale } = raw as Record<string, unknown>;
  if (typeof requestId !== "string" || !REQUEST_ID_PATTERN.test(requestId))
    throw new DesktopSpeechInputError();
  if (!(pcm instanceof Uint8Array) || pcm.byteLength === 0 || pcm.byteLength % 2 !== 0)
    throw new DesktopSpeechInputError();
  if (typeof locale !== "string") throw new DesktopSpeechInputError();
  if (pcm.byteLength > VOICE_RECORDING_MAX_PCM_BYTES)
    return { kind: "refused", requestId, code: "too-long" };
  if (locale.length > MAXIMUM_LOCALE_LENGTH || !LOCALE_PATTERN.test(locale))
    return { kind: "refused", requestId, code: "unsupported-locale" };
  return { kind: "valid", requestId, pcm, locale };
}

export function isDesktopSpeechSupportedSystem(systemVersion: string): boolean {
  return Number.parseInt(systemVersion, 10) >= MINIMUM_MACOS_MAJOR;
}

/** How a helper run ended. */
export type DesktopSpeechRunOutcome =
  | { readonly kind: "exited"; readonly code: number | null; readonly stdout: string }
  | { readonly kind: "cancelled" }
  | { readonly kind: "timed-out" }
  /** It wrote more than any answer needs and was stopped. */
  | { readonly kind: "overflowed" }
  | { readonly kind: "spawn-failed" };

/** Maps a `transcribe` run to the bridge's answer. */
export function speechTranscribeResult(
  outcome: DesktopSpeechRunOutcome,
): DesktopSpeechTranscribeResult {
  if (outcome.kind === "cancelled") return { ok: false, code: "cancelled" };
  if (outcome.kind !== "exited") return { ok: false, code: "failed" };
  switch (outcome.code) {
    case DESKTOP_SPEECH_HELPER_EXIT.ok: {
      const text = parseHelperAnswer(outcome.stdout, "text");
      return typeof text === "string" ? { ok: true, text } : { ok: false, code: "failed" };
    }
    case DESKTOP_SPEECH_HELPER_EXIT.unsupportedLocale:
      return { ok: false, code: "unsupported-locale" };
    case DESKTOP_SPEECH_HELPER_EXIT.unavailable:
    case DESKTOP_SPEECH_HELPER_EXIT.unsupportedOS:
      return { ok: false, code: "unavailable" };
    default:
      return { ok: false, code: "failed" };
  }
}

/**
 * Maps an `available` run to the bridge's state, and whether it is definite
 * (kept for the app's lifetime). A failed or slow probe is asked again.
 */
export function speechAvailableState(outcome: DesktopSpeechRunOutcome): {
  readonly state: DesktopSpeechState;
  readonly definite: boolean;
} {
  if (outcome.kind === "exited") {
    if (outcome.code === DESKTOP_SPEECH_HELPER_EXIT.ok) {
      const locales = parseHelperAnswer(outcome.stdout, "locales");
      if (
        Array.isArray(locales) &&
        locales.length > 0 &&
        locales.every((locale) => typeof locale === "string" && LOCALE_PATTERN.test(locale))
      ) {
        return { state: { available: true, locales: locales as string[] }, definite: true };
      }
    }
    // SpeechTranscriber is not available on this system.
    if (
      outcome.code === DESKTOP_SPEECH_HELPER_EXIT.unavailable ||
      outcome.code === DESKTOP_SPEECH_HELPER_EXIT.unsupportedOS
    ) {
      return { state: { available: false, reason: "unsupported-os" }, definite: true };
    }
  }
  return { state: { available: false, reason: "failed" }, definite: false };
}

function parseHelperAnswer(stdout: string, key: string): unknown {
  try {
    const parsed: unknown = JSON.parse(stdout);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)[key]
      : undefined;
  } catch {
    return undefined;
  }
}

type HelperStopReason = "cancelled" | "timed-out" | "overflowed";

interface RunningHelper {
  readonly outcome: Promise<DesktopSpeechRunOutcome>;
  readonly cancel: () => void;
}

function runHelper(
  deps: DesktopSpeechDependencies,
  args: ReadonlyArray<string>,
  timeoutMs: number,
): RunningHelper {
  let finish: ((outcome: DesktopSpeechRunOutcome) => void) | null = null;
  let stop: ((reason: HelperStopReason) => void) | null = null;
  const outcome = new Promise<DesktopSpeechRunOutcome>((resolve) => {
    let settled = false;
    let ending: HelperStopReason | null = null;
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let child: DesktopSpeechChild;
    finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => stop?.("timed-out"), timeoutMs);
    try {
      child = deps.spawn(deps.helperPath, args, {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch {
      finish({ kind: "spawn-failed" });
      return;
    }
    stop = (reason) => {
      if (settled || ending) return;
      ending = reason;
      // The run ends when the process does; SIGKILL cannot be ignored.
      child.kill("SIGKILL");
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.byteLength;
      if (stdoutBytes <= MAXIMUM_STDOUT_BYTES) stdout.push(chunk);
      else stop?.("overflowed");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrBytes < MAXIMUM_STDERR_BYTES) stderr.push(chunk);
      stderrBytes += chunk.byteLength;
    });
    child.once("error", () => finish?.({ kind: "spawn-failed" }));
    child.once("close", (code: number | null) => {
      if (ending) return finish?.({ kind: ending });
      if (code !== DESKTOP_SPEECH_HELPER_EXIT.ok) {
        const message = Buffer.concat(stderr).toString("utf8").slice(0, MAXIMUM_STDERR_BYTES);
        deps.log(`speech helper ${args[0]} exited code=${code} ${JSON.stringify(message.trim())}`);
      }
      finish?.({ kind: "exited", code, stdout: Buffer.concat(stdout).toString("utf8") });
    });
  });
  return {
    outcome,
    cancel: () => {
      if (stop) stop("cancelled");
      else finish?.({ kind: "cancelled" });
    },
  };
}

export function createDesktopSpeech(deps: DesktopSpeechDependencies): DesktopSpeech {
  let definiteState: DesktopSpeechState | null = null;
  let probing: Promise<DesktopSpeechState> | null = null;
  let active: {
    readonly requestId: string;
    cancelled: boolean;
    helper: RunningHelper | null;
  } | null = null;

  async function probe(): Promise<DesktopSpeechState> {
    if (deps.platform !== "darwin") return { available: false, reason: "unsupported-platform" };
    if (!isDesktopSpeechSupportedSystem(deps.systemVersion))
      return { available: false, reason: "unsupported-os" };
    try {
      await FS.access(deps.helperPath, FS.constants.X_OK);
    } catch {
      return { available: false, reason: "helper-missing" };
    }
    const outcome = await runHelper(
      deps,
      ["available"],
      deps.availableTimeoutMs ?? DESKTOP_SPEECH_AVAILABLE_TIMEOUT_MS,
    ).outcome;
    const { state, definite } = speechAvailableState(outcome);
    if (definite) definiteState = state;
    return state;
  }

  function getState(): Promise<DesktopSpeechState> {
    if (definiteState) return Promise.resolve(definiteState);
    probing ??= probe().finally(() => {
      probing = null;
    });
    return probing;
  }

  async function transcribe(raw: unknown): Promise<DesktopSpeechTranscribeResult> {
    const input = validateSpeechTranscribeInput(raw);
    if (input.kind === "refused") return { ok: false, code: input.code };
    // A new dictation supersedes the one still running.
    if (active) cancel(active.requestId);
    const run: NonNullable<typeof active> = {
      requestId: input.requestId,
      cancelled: false,
      helper: null,
    };
    active = run;
    let directory: string | null = null;
    try {
      const state = await getState();
      if (run.cancelled) return { ok: false, code: "cancelled" };
      if (!state.available) return { ok: false, code: "unavailable" };
      // mkdtemp creates the directory 0700; the recording is readable by this user only.
      directory = await FS.mkdtemp(Path.join(deps.temporaryDirectory, "ryco-speech-"));
      const file = Path.join(directory, "recording.wav");
      await FS.writeFile(file, pcm16ToWav(input.pcm), { mode: 0o600, flag: "wx" });
      if (run.cancelled) return { ok: false, code: "cancelled" };
      run.helper = runHelper(
        deps,
        ["transcribe", input.locale, file],
        deps.transcribeTimeoutMs ?? DESKTOP_SPEECH_TRANSCRIBE_TIMEOUT_MS,
      );
      const outcome = await run.helper.outcome;
      if (outcome.kind === "timed-out") deps.log("speech helper transcribe timed out");
      return speechTranscribeResult(outcome);
    } catch (error) {
      deps.log(
        `speech transcribe failed ${error instanceof Error ? error.message : String(error)}`,
      );
      return { ok: false, code: run.cancelled ? "cancelled" : "failed" };
    } finally {
      if (active === run) active = null;
      if (directory) await FS.rm(directory, { recursive: true, force: true }).catch(() => {});
    }
  }

  function cancel(raw: unknown): void {
    if (typeof raw !== "string" || !active || active.requestId !== raw) return;
    active.cancelled = true;
    active.helper?.cancel();
    active = null;
  }

  return { getState, transcribe, cancel };
}

/** The OS page where the person allows apps to use the microphone, or null where there is none. */
export function microphoneSettingsUrl(platform: NodeJS.Platform): string | null {
  if (platform === "darwin")
    return "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone";
  if (platform === "win32") return "ms-settings:privacy-microphone";
  return null;
}

/** Packaged: beside the other helpers in Resources. Development: `apps/desktop/resources`. */
export function resolveDesktopSpeechHelperPath(input: {
  readonly isPackaged: boolean;
  readonly resourcesPath: string;
  readonly moduleDirectory: string;
}): string {
  return input.isPackaged
    ? Path.join(input.resourcesPath, DESKTOP_SPEECH_HELPER_FILE_NAME)
    : Path.resolve(input.moduleDirectory, "../resources", DESKTOP_SPEECH_HELPER_FILE_NAME);
}
