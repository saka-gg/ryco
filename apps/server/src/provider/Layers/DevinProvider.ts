/**
 * Devin provider status: the CLI's version, its login (`devin auth status`, unless the instance
 * gives it an API key), and the account's models from a short `devin acp` session.
 *
 * @module DevinProvider
 */
import {
  DEVIN_DEFAULT_MODEL,
  type DevinSettings,
  type ModelCapabilities,
  ProviderDriverKind,
  type ServerProviderModel,
} from "@ryco/contracts";
import { createModelCapabilities } from "@ryco/shared/model";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { acpSessionModelChoices } from "../acp/AcpModelSelection.ts";
import {
  DEVIN_AUTH_STATUS_COMMAND_ARGS,
  devinApiKeyVariable,
  devinAuthStatusSignedOut,
  devinBinary,
  isDevinSignInRequiredError,
  makeDevinAcpRuntime,
} from "../acp/DevinAcpSupport.ts";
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

export const DEVIN_PRESENTATION = {
  displayName: "Devin",
  badgeLabel: "Early Access",
  showInteractionModeToggle: true,
  supportsAskMode: false,
} as const;
const PROVIDER = ProviderDriverKind.make("devin");
const EMPTY_CAPABILITIES: ModelCapabilities = createModelCapabilities({
  optionDescriptors: [],
});

const CLI_PROBE_TIMEOUT_MS = 4_000;
const DEVIN_ACP_MODEL_DISCOVERY_TIMEOUT_MS = 20_000;
export const DEVIN_SIGN_IN_MESSAGE =
  "The Devin CLI is not signed in. Sign in from Settings, or run `devin auth login` in a terminal.";

const DEVIN_DEFAULT_MODEL_ENTRY: ServerProviderModel = {
  slug: DEVIN_DEFAULT_MODEL,
  name: "Devin default",
  isCustom: false,
  capabilities: EMPTY_CAPABILITIES,
};

function devinModels(
  customModels: ReadonlyArray<string> | undefined,
  discovered: ReadonlyArray<ServerProviderModel> = [],
): ReadonlyArray<ServerProviderModel> {
  return providerModelsFromSettings(
    [DEVIN_DEFAULT_MODEL_ENTRY, ...discovered],
    PROVIDER,
    customModels ?? [],
    EMPTY_CAPABILITIES,
  );
}

export function buildInitialDevinProviderSnapshot(settings: DevinSettings): ServerProviderDraft {
  return buildPendingServerProvider({
    presentation: DEVIN_PRESENTATION,
    enabled: settings.enabled,
    checkedAt: new Date().toISOString(),
    models: devinModels(settings.customModels),
    pending: { installed: true, message: "Checking Devin CLI availability..." },
  });
}

/** The models a session offers, from its ACP model list or its `model` session option. */
export function devinModelsFromSessionSetup(
  sessionSetupResult: Parameters<typeof acpSessionModelChoices>[0],
): ReadonlyArray<ServerProviderModel> {
  const seen = new Set<string>([DEVIN_DEFAULT_MODEL]);
  return acpSessionModelChoices(sessionSetupResult).flatMap((model) => {
    const slug = model.slug.trim();
    if (seen.has(slug)) return [];
    seen.add(slug);
    return [
      { slug, name: model.name.trim() || slug, isCustom: false, capabilities: EMPTY_CAPABILITIES },
    ];
  });
}

const discoverDevinModelsViaAcp = (settings: DevinSettings, environment: NodeJS.ProcessEnv) =>
  Effect.gen(function* () {
    const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const acp = yield* makeDevinAcpRuntime({
      devinSettings: settings,
      environment,
      childProcessSpawner,
      cwd: process.cwd(),
      clientInfo: { name: "ryco-provider-probe", version: "0.0.0" },
    });
    const started = yield* acp.start();
    return devinModelsFromSessionSetup(started.sessionSetupResult);
  }).pipe(Effect.scoped);

const runDevinCommand = (
  settings: DevinSettings,
  environment: NodeJS.ProcessEnv,
  args: ReadonlyArray<string>,
) => {
  const command = devinBinary(settings);
  return spawnAndCollect(
    command,
    ChildProcess.make(command, [...args], {
      env: environment,
      shell: process.platform === "win32",
    }),
  );
};

export const checkDevinProviderStatus = Effect.fn("checkDevinProviderStatus")(function* (
  settings: DevinSettings,
  environment: NodeJS.ProcessEnv = process.env,
): Effect.fn.Return<ServerProviderDraft, never, ChildProcessSpawner.ChildProcessSpawner> {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const fallbackModels = devinModels(settings.customModels);
  const failed = (probe: {
    readonly installed: boolean;
    readonly version: string | null;
    readonly message: string;
    readonly signedOut?: boolean;
  }) =>
    buildServerProvider({
      presentation: DEVIN_PRESENTATION,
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
      presentation: DEVIN_PRESENTATION,
      checkedAt,
      models: fallbackModels,
    });
  }

  const versionResult = yield* runDevinCommand(settings, environment, ["--version"]).pipe(
    Effect.timeoutOption(CLI_PROBE_TIMEOUT_MS),
    Effect.result,
  );
  if (Result.isFailure(versionResult)) {
    const missing = isCommandMissingCause(versionResult.failure);
    return failed({
      installed: !missing,
      version: null,
      message: missing
        ? "Devin CLI (`devin`) is not installed or not on PATH."
        : "Failed to execute the Devin CLI health check.",
    });
  }
  if (Option.isNone(versionResult.success)) {
    return failed({
      installed: true,
      version: null,
      message: "Devin CLI is installed but timed out while running `devin --version`.",
    });
  }
  const versionOutput = versionResult.success.value;
  const version = parseGenericCliVersion(`${versionOutput.stdout}\n${versionOutput.stderr}`);
  if (versionOutput.code !== 0) {
    return failed({
      installed: true,
      version,
      message: "Devin CLI is installed but failed to run.",
    });
  }

  // With an API key the CLI needs no login, so only a stored login is checked.
  if (devinApiKeyVariable(environment) === undefined) {
    const authResult = yield* runDevinCommand(settings, environment, [
      ...DEVIN_AUTH_STATUS_COMMAND_ARGS,
    ]).pipe(Effect.timeoutOption(CLI_PROBE_TIMEOUT_MS), Effect.result);
    if (
      Result.isSuccess(authResult) &&
      Option.isSome(authResult.success) &&
      devinAuthStatusSignedOut(authResult.success.value)
    ) {
      return failed({ installed: true, version, signedOut: true, message: DEVIN_SIGN_IN_MESSAGE });
    }
  }

  const discoveryExit = yield* discoverDevinModelsViaAcp(settings, environment).pipe(
    Effect.timeoutOption(DEVIN_ACP_MODEL_DISCOVERY_TIMEOUT_MS),
    Effect.exit,
  );
  if (Exit.isFailure(discoveryExit)) {
    const signedOut = Option.exists(
      Cause.findErrorOption(discoveryExit.cause),
      isDevinSignInRequiredError,
    );
    if (!signedOut) {
      yield* Effect.logWarning("Devin ACP model discovery failed", {
        cause: Cause.pretty(discoveryExit.cause),
      });
    }
    return failed({
      installed: true,
      version,
      signedOut,
      message: signedOut
        ? DEVIN_SIGN_IN_MESSAGE
        : "Devin CLI is installed but ACP startup failed. Check server logs for details.",
    });
  }
  if (Option.isNone(discoveryExit.value)) {
    return failed({
      installed: true,
      version,
      message: `Devin CLI is installed but ACP startup timed out after ${DEVIN_ACP_MODEL_DISCOVERY_TIMEOUT_MS}ms.`,
    });
  }
  const discovered = discoveryExit.value.value;
  // A signed-out `devin acp` can still open a session; it then offers no models.
  if (discovered.length === 0) {
    return buildServerProvider({
      presentation: DEVIN_PRESENTATION,
      enabled: settings.enabled,
      checkedAt,
      models: fallbackModels,
      probe: {
        installed: true,
        version,
        status: "warning",
        auth: { status: "unknown" },
        message:
          "Devin started but offered no models. If the CLI is signed out, sign in from Settings or run `devin auth login`.",
      },
    });
  }

  return buildServerProvider({
    presentation: DEVIN_PRESENTATION,
    enabled: settings.enabled,
    checkedAt,
    models: devinModels(settings.customModels, discovered),
    probe: { installed: true, version, status: "ready", auth: { status: "authenticated" } },
  });
});
