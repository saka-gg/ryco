import {
  ANTIGRAVITY_DEFAULT_MODEL,
  type AntigravitySettings,
  type ProviderInteractionMode,
  type RuntimeMode,
} from "@ryco/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { ChildProcessSpawner } from "effect/process";
import * as EffectAcpErrors from "effect-acp/errors";

import {
  type AcpStartupPhase,
  AcpSessionRuntime,
  type AcpSessionRuntimeOptions,
  type AcpSessionRuntimeShape,
  type AcpSpawnInput,
} from "./AcpSessionRuntime.ts";
import type { AcpSessionModeState } from "./AcpRuntimeModel.ts";

/**
 * Google Antigravity runs as its official ACP server, `agy acp`, exactly as an editor runs it:
 * the user's own CLI, configuration and Google login, no extra flags, environment or profile.
 * Ryco never calls `authenticate`, because for a signed-out CLI that opens Google's sign-in page
 * in a browser on the node; a session started without a login fails instead, and the person signs
 * in with `agy acp --login` (see `signInCommands.ts`).
 */
export type AntigravityAcpRuntimeSettings = Pick<AntigravitySettings, "binaryPath">;

export interface AntigravityAcpRuntimeInput extends Omit<
  AcpSessionRuntimeOptions,
  "authMethodId" | "spawn"
> {
  readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly antigravitySettings: AntigravityAcpRuntimeSettings | null | undefined;
  readonly environment?: NodeJS.ProcessEnv;
}

export const ANTIGRAVITY_SIGN_IN_COMMAND_ARGS = ["acp", "--login"] as const;

export function antigravityBinary(settings: AntigravityAcpRuntimeSettings | null | undefined) {
  return settings?.binaryPath?.trim() || "agy";
}

export function buildAntigravityAcpSpawnInput(
  settings: AntigravityAcpRuntimeSettings | null | undefined,
  cwd: string,
  environment?: NodeJS.ProcessEnv,
): AcpSpawnInput {
  return {
    command: antigravityBinary(settings),
    args: ["acp"],
    cwd,
    ...(environment ? { env: environment } : {}),
  };
}

const ANTIGRAVITY_PHASE_TIMEOUT_HINTS: Partial<Record<AcpStartupPhase, string>> = {
  "session/new": "If the Antigravity CLI is signed out, sign in with `agy acp --login`.",
};

export const makeAntigravityAcpRuntime = (
  input: AntigravityAcpRuntimeInput,
): Effect.Effect<AcpSessionRuntimeShape, EffectAcpErrors.AcpError, Scope.Scope> =>
  Effect.gen(function* () {
    const { antigravitySettings, environment, childProcessSpawner, ...options } = input;
    const acpContext = yield* Layer.build(
      AcpSessionRuntime.layer({
        ...options,
        spawn: buildAntigravityAcpSpawnInput(antigravitySettings, input.cwd, environment),
        phaseTimeoutHints: { ...ANTIGRAVITY_PHASE_TIMEOUT_HINTS, ...options.phaseTimeoutHints },
      }).pipe(
        Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, childProcessSpawner)),
      ),
    );
    return yield* Effect.service(AcpSessionRuntime).pipe(Effect.provide(acpContext));
  });

const isAcpRequestError = Schema.is(EffectAcpErrors.AcpRequestError);

/** ACP's `auth_required`: the CLI has no login (or the login expired). */
export function isAntigravitySignInRequiredError(error: unknown): boolean {
  return isAcpRequestError(error) && error.code === -32000;
}

/** The agent's model id for a Ryco model slug; empty keeps the session's current model. */
export function resolveAntigravityAcpModelId(model: string | null | undefined): string {
  const trimmed = model?.trim() ?? "";
  return trimmed === ANTIGRAVITY_DEFAULT_MODEL ? "" : trimmed;
}

/**
 * The Antigravity session mode for a turn. Plan turns run in `plan`; otherwise the access mode
 * picks the mode that approves as much on its own. Full access stays in `default`: the agent asks
 * and Ryco approves every request once, so nothing is written to the CLI's own permission rules.
 */
export function antigravitySessionModeId(input: {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode | undefined;
  readonly modeState: AcpSessionModeState | undefined;
}): string | undefined {
  const modeState = input.modeState;
  if (!modeState) return undefined;
  const wanted =
    input.interactionMode === "plan"
      ? "plan"
      : input.runtimeMode === "auto-accept-edits"
        ? "accept-edits"
        : input.runtimeMode === "auto"
          ? "auto"
          : "default";
  if (modeState.availableModes.some((mode) => mode.id === wanted)) return wanted;
  return modeState.availableModes.some((mode) => mode.id === "default") ? "default" : undefined;
}
