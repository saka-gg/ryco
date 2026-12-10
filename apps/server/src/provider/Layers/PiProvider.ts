/**
 * The Pi instance's status: `pi --version`, then the model catalog from a short-lived, tool-free
 * RPC process. Pi lists only models whose provider has credentials, so an empty catalog means
 * no provider is signed in.
 *
 * @module PiProvider
 */
import { type PiSettings, ProviderDriverKind, type ServerProviderModel } from "@ryco/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  buildDisabledServerProvider,
  buildPendingServerProvider,
  buildServerProvider,
  isCommandMissingCause,
  parseGenericCliVersion,
  providerModelsFromSettings,
  type ServerProviderDraft,
  spawnAndCollect,
} from "../providerSnapshot.ts";
import {
  EMPTY_PI_CAPABILITIES,
  PI_DEFAULT_MODEL_ENTRY,
  piModelsFromCatalog,
} from "../pi/piModels.ts";
import { openPiOneShot } from "../pi/piOneShot.ts";

export const PI_PRESENTATION = {
  displayName: "Pi",
  badgeLabel: "Early Access",
  // Plan mode comes from Ryco's own Pi extension (`piExtension.ts`); Pi has no ask mode.
  showInteractionModeToggle: true,
  supportsAskMode: false,
  supportsTurnSteering: true,
} as const;

const PROVIDER = ProviderDriverKind.make("pi");
const VERSION_PROBE_TIMEOUT_MS = 8_000;
const MODEL_DISCOVERY_TIMEOUT_MS = 20_000;
const NO_MODELS_MESSAGE =
  "Pi has no model provider signed in. Run `pi` in a terminal and use `/login`, or set a provider's API key in this instance's environment.";

function piModels(
  customModels: ReadonlyArray<string> | undefined,
  discovered: ReadonlyArray<ServerProviderModel> = [],
): ReadonlyArray<ServerProviderModel> {
  return providerModelsFromSettings(
    [PI_DEFAULT_MODEL_ENTRY, ...discovered],
    PROVIDER,
    customModels ?? [],
    EMPTY_PI_CAPABILITIES,
  );
}

export function buildInitialPiProviderSnapshot(settings: PiSettings): ServerProviderDraft {
  return buildPendingServerProvider({
    presentation: PI_PRESENTATION,
    enabled: settings.enabled,
    checkedAt: new Date().toISOString(),
    models: piModels(settings.customModels),
    pending: { installed: true, message: "Checking Pi availability..." },
  });
}

const discoverPiModels = (settings: PiSettings, environment: NodeJS.ProcessEnv) =>
  Effect.gen(function* () {
    const connection = yield* openPiOneShot({
      binaryPath: settings.binaryPath,
      env: environment,
      cwd: process.cwd(),
    });
    return piModelsFromCatalog(yield* connection.request({ type: "get_available_models" }));
  }).pipe(Effect.scoped);

export const checkPiProviderStatus = Effect.fn("checkPiProviderStatus")(function* (
  settings: PiSettings,
  environment: NodeJS.ProcessEnv = process.env,
): Effect.fn.Return<ServerProviderDraft, never, ChildProcessSpawner.ChildProcessSpawner> {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const fallbackModels = piModels(settings.customModels);
  const failed = (probe: {
    readonly installed: boolean;
    readonly version: string | null;
    readonly message: string;
    readonly signedOut?: boolean;
  }) =>
    buildServerProvider({
      presentation: PI_PRESENTATION,
      enabled: settings.enabled,
      checkedAt,
      models: fallbackModels,
      probe: {
        installed: probe.installed,
        version: probe.version,
        status: "error",
        auth: { status: probe.signedOut ? "unauthenticated" : "unknown" },
        message: probe.message,
      },
    });

  if (!settings.enabled) {
    return buildDisabledServerProvider({
      presentation: PI_PRESENTATION,
      checkedAt,
      models: fallbackModels,
    });
  }

  const versionResult = yield* spawnAndCollect(
    settings.binaryPath,
    ChildProcess.make(settings.binaryPath, ["--version"], {
      env: environment,
      shell: process.platform === "win32",
    }),
  ).pipe(Effect.timeoutOption(VERSION_PROBE_TIMEOUT_MS), Effect.result);
  if (Result.isFailure(versionResult)) {
    const missing = isCommandMissingCause(versionResult.failure);
    return failed({
      installed: !missing,
      version: null,
      message: missing
        ? "Pi (`pi`) is not installed or not on PATH. Install it with `npm install -g @earendil-works/pi-coding-agent`."
        : "Failed to run `pi --version`.",
    });
  }
  if (Option.isNone(versionResult.success)) {
    return failed({
      installed: true,
      version: null,
      message: "Pi is installed but timed out while running `pi --version`.",
    });
  }
  const versionOutput = versionResult.success.value;
  const version = parseGenericCliVersion(`${versionOutput.stdout}\n${versionOutput.stderr}`);
  if (versionOutput.code !== 0) {
    return failed({ installed: true, version, message: "Pi is installed but failed to run." });
  }

  const discovery = yield* discoverPiModels(settings, environment).pipe(
    Effect.timeoutOption(MODEL_DISCOVERY_TIMEOUT_MS),
    Effect.exit,
  );
  if (Exit.isFailure(discovery)) {
    yield* Effect.logWarning("Pi model discovery failed", {
      cause: Cause.pretty(discovery.cause),
    });
    return failed({
      installed: true,
      version,
      message: "Pi is installed but its RPC mode failed to start. Check server logs for details.",
    });
  }
  if (Option.isNone(discovery.value)) {
    return failed({
      installed: true,
      version,
      message: `Pi is installed but did not list its models within ${MODEL_DISCOVERY_TIMEOUT_MS}ms.`,
    });
  }
  const discovered = discovery.value.value;
  if (discovered.length === 0) {
    return failed({ installed: true, version, signedOut: true, message: NO_MODELS_MESSAGE });
  }
  return buildServerProvider({
    presentation: PI_PRESENTATION,
    enabled: settings.enabled,
    checkedAt,
    models: piModels(settings.customModels, discovered),
    probe: {
      installed: true,
      version,
      status: "ready",
      auth: { status: "authenticated" },
    },
  });
});
