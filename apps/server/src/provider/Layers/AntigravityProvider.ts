import {
  ANTIGRAVITY_DEFAULT_MODEL,
  type AntigravitySettings,
  type ModelCapabilities,
  ProviderDriverKind,
  type ServerProviderModel,
} from "@ryco/contracts";
import type * as EffectAcpSchema from "effect-acp/schema";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { createModelCapabilities } from "@ryco/shared/model";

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
  antigravityBinary,
  isAntigravitySignInRequiredError,
  makeAntigravityAcpRuntime,
} from "../acp/AntigravityAcpSupport.ts";
import { readAntigravityUsage } from "./AntigravityUsage.ts";

export const ANTIGRAVITY_PRESENTATION = {
  displayName: "Antigravity",
  badgeLabel: "Early Access",
  showInteractionModeToggle: true,
  supportsAskMode: false,
} as const;
const PROVIDER = ProviderDriverKind.make("antigravity");
const EMPTY_CAPABILITIES: ModelCapabilities = createModelCapabilities({
  optionDescriptors: [],
});

const VERSION_PROBE_TIMEOUT_MS = 4_000;
const ANTIGRAVITY_ACP_MODEL_DISCOVERY_TIMEOUT_MS = 20_000;
const SIGN_IN_MESSAGE =
  "The Antigravity CLI is not signed in. Sign in from Settings, or run `agy acp --login` in a terminal.";

const ANTIGRAVITY_DEFAULT_MODEL_ENTRY: ServerProviderModel = {
  slug: ANTIGRAVITY_DEFAULT_MODEL,
  name: "Antigravity default",
  isCustom: false,
  capabilities: EMPTY_CAPABILITIES,
};

function antigravityModels(
  customModels: ReadonlyArray<string> | undefined,
  discovered: ReadonlyArray<ServerProviderModel> = [],
): ReadonlyArray<ServerProviderModel> {
  return providerModelsFromSettings(
    [ANTIGRAVITY_DEFAULT_MODEL_ENTRY, ...discovered],
    PROVIDER,
    customModels ?? [],
    EMPTY_CAPABILITIES,
  );
}

export function buildInitialAntigravityProviderSnapshot(
  settings: AntigravitySettings,
): ServerProviderDraft {
  return buildPendingServerProvider({
    presentation: ANTIGRAVITY_PRESENTATION,
    enabled: settings.enabled,
    checkedAt: new Date().toISOString(),
    models: antigravityModels(settings.customModels),
    pending: { installed: true, message: "Checking Antigravity CLI availability..." },
  });
}

/** The models the account offers, from a session's ACP model list (thinking levels included). */
export function antigravityModelsFromSessionModelState(
  modelState: EffectAcpSchema.SessionModelState | null | undefined,
): ReadonlyArray<ServerProviderModel> {
  const seen = new Set<string>([ANTIGRAVITY_DEFAULT_MODEL]);
  return (modelState?.availableModels ?? []).flatMap((model) => {
    const slug = model.modelId.trim();
    if (!slug || seen.has(slug)) return [];
    seen.add(slug);
    return [
      { slug, name: model.name.trim() || slug, isCustom: false, capabilities: EMPTY_CAPABILITIES },
    ];
  });
}

const discoverAntigravityModelsViaAcp = (
  settings: AntigravitySettings,
  environment: NodeJS.ProcessEnv,
) =>
  Effect.gen(function* () {
    const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const acp = yield* makeAntigravityAcpRuntime({
      antigravitySettings: settings,
      environment,
      childProcessSpawner,
      cwd: process.cwd(),
      clientInfo: { name: "ryco-provider-probe", version: "0.0.0" },
    });
    const started = yield* acp.start();
    return antigravityModelsFromSessionModelState(started.sessionSetupResult.models);
  }).pipe(Effect.scoped);

const runAntigravityVersionCommand = (
  settings: AntigravitySettings,
  environment: NodeJS.ProcessEnv,
) => {
  const command = antigravityBinary(settings);
  return spawnAndCollect(
    command,
    ChildProcess.make(command, ["--version"], {
      env: environment,
      shell: process.platform === "win32",
    }),
  );
};

export const checkAntigravityProviderStatus = Effect.fn("checkAntigravityProviderStatus")(
  function* (
    settings: AntigravitySettings,
    environment: NodeJS.ProcessEnv = process.env,
  ): Effect.fn.Return<ServerProviderDraft, never, ChildProcessSpawner.ChildProcessSpawner> {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    const fallbackModels = antigravityModels(settings.customModels);
    const failed = (probe: {
      readonly installed: boolean;
      readonly version: string | null;
      readonly message: string;
      readonly signedOut?: boolean;
    }) =>
      buildServerProvider({
        presentation: ANTIGRAVITY_PRESENTATION,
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
        presentation: ANTIGRAVITY_PRESENTATION,
        checkedAt,
        models: fallbackModels,
      });
    }

    const versionResult = yield* runAntigravityVersionCommand(settings, environment).pipe(
      Effect.timeoutOption(VERSION_PROBE_TIMEOUT_MS),
      Effect.result,
    );
    if (Result.isFailure(versionResult)) {
      const missing = isCommandMissingCause(versionResult.failure);
      return failed({
        installed: !missing,
        version: null,
        message: missing
          ? "Antigravity CLI (`agy`) is not installed or not on PATH."
          : "Failed to execute the Antigravity CLI health check.",
      });
    }
    if (Option.isNone(versionResult.success)) {
      return failed({
        installed: true,
        version: null,
        message: "Antigravity CLI is installed but timed out while running `agy --version`.",
      });
    }
    const versionOutput = versionResult.success.value;
    const version = parseGenericCliVersion(`${versionOutput.stdout}\n${versionOutput.stderr}`);
    if (versionOutput.code !== 0) {
      return failed({
        installed: true,
        version,
        message: "Antigravity CLI is installed but failed to run.",
      });
    }

    const discoveryExit = yield* discoverAntigravityModelsViaAcp(settings, environment).pipe(
      Effect.timeoutOption(ANTIGRAVITY_ACP_MODEL_DISCOVERY_TIMEOUT_MS),
      Effect.exit,
    );
    if (Exit.isFailure(discoveryExit)) {
      const signedOut = Option.exists(
        Cause.findErrorOption(discoveryExit.cause),
        isAntigravitySignInRequiredError,
      );
      if (!signedOut) {
        yield* Effect.logWarning("Antigravity ACP model discovery failed", {
          cause: Cause.pretty(discoveryExit.cause),
        });
      }
      return failed({
        installed: true,
        version,
        signedOut,
        message: signedOut
          ? SIGN_IN_MESSAGE
          : "Antigravity CLI is installed but ACP startup failed. Check server logs for details.",
      });
    }
    if (Option.isNone(discoveryExit.value)) {
      return failed({
        installed: true,
        version,
        message: `Antigravity CLI is installed but ACP startup timed out after ${ANTIGRAVITY_ACP_MODEL_DISCOVERY_TIMEOUT_MS}ms.`,
      });
    }

    const rateLimits = yield* readAntigravityUsage(antigravityBinary(settings), environment);
    return buildServerProvider({
      presentation: ANTIGRAVITY_PRESENTATION,
      enabled: settings.enabled,
      checkedAt,
      models: antigravityModels(settings.customModels, discoveryExit.value.value),
      rateLimits,
      probe: {
        installed: true,
        version,
        status: "ready",
        auth: { status: "authenticated" },
      },
    });
  },
);
