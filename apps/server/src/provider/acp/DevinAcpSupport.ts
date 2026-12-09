/**
 * Devin CLI (Cognition) through its ACP server, `devin acp`, as an ACP editor runs it: the CLI the
 * person installed, with its own configuration and login. The CLI reads `WINDSURF_API_KEY` when
 * the instance (or node) sets it, otherwise the credentials `devin auth login` stored. Ryco never
 * reads those credentials and never calls ACP `authenticate` (Devin's advertised method is a
 * browser login); a signed-out CLI reports "not signed in" and the person signs in with
 * `devin auth login` in a terminal (`signInCommands.ts`).
 *
 * @module DevinAcpSupport
 */
import {
  DEVIN_DEFAULT_MODEL,
  type DevinSettings,
  type ProviderApprovalDecision,
  type ProviderInteractionMode,
  type RuntimeMode,
} from "@ryco/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { ChildProcessSpawner } from "effect/process";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/schema";

import type { AcpSessionModeState } from "./AcpRuntimeModel.ts";
import {
  type AcpStartupPhase,
  AcpSessionRuntime,
  type AcpSessionRuntimeOptions,
  type AcpSessionRuntimeShape,
  type AcpSpawnInput,
} from "./AcpSessionRuntime.ts";

export type DevinAcpRuntimeSettings = Pick<DevinSettings, "binaryPath">;

export interface DevinAcpRuntimeInput extends Omit<
  AcpSessionRuntimeOptions,
  "authMethodId" | "spawn"
> {
  readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly devinSettings: DevinAcpRuntimeSettings | null | undefined;
  readonly environment?: NodeJS.ProcessEnv;
}

export const DEVIN_SIGN_IN_COMMAND_ARGS = ["auth", "login"] as const;
export const DEVIN_AUTH_STATUS_COMMAND_ARGS = ["auth", "status"] as const;

/** Variables `devin acp` reads instead of a stored login. Named, never shown. */
export const DEVIN_API_KEY_VARIABLES = ["WINDSURF_API_KEY"] as const;

export function devinBinary(settings: DevinAcpRuntimeSettings | null | undefined): string {
  return settings?.binaryPath?.trim() || "devin";
}

/** The variable that makes `devin acp` use an API key instead of a login, if one is set. */
export function devinApiKeyVariable(
  environment: NodeJS.ProcessEnv | undefined,
): (typeof DEVIN_API_KEY_VARIABLES)[number] | undefined {
  return DEVIN_API_KEY_VARIABLES.find((name) => (environment?.[name]?.trim() ?? "") !== "");
}

export function buildDevinAcpSpawnInput(
  settings: DevinAcpRuntimeSettings | null | undefined,
  cwd: string,
  environment?: NodeJS.ProcessEnv,
): AcpSpawnInput {
  return {
    command: devinBinary(settings),
    args: ["acp"],
    cwd,
    ...(environment ? { env: environment } : {}),
  };
}

const DEVIN_PHASE_TIMEOUT_HINTS: Partial<Record<AcpStartupPhase, string>> = {
  "session/new": "If the Devin CLI is signed out, sign in with `devin auth login`.",
  "session/load": "If the Devin CLI is signed out, sign in with `devin auth login`.",
};

/**
 * Ryco answers Devin's `ask_user_question` through ACP form elicitation (`AcpElicitation.ts`);
 * URL elicitation is not offered.
 */
export const DEVIN_CLIENT_CAPABILITIES = {
  elicitation: { form: {} },
} satisfies NonNullable<EffectAcpSchema.InitializeRequest["clientCapabilities"]>;

export const makeDevinAcpRuntime = (
  input: DevinAcpRuntimeInput,
): Effect.Effect<AcpSessionRuntimeShape, EffectAcpErrors.AcpError, Scope.Scope> =>
  Effect.gen(function* () {
    const { devinSettings, environment, childProcessSpawner, ...options } = input;
    const acpContext = yield* Layer.build(
      AcpSessionRuntime.layer({
        ...options,
        clientCapabilities: { ...DEVIN_CLIENT_CAPABILITIES, ...options.clientCapabilities },
        spawn: buildDevinAcpSpawnInput(devinSettings, input.cwd, environment),
        phaseTimeoutHints: { ...DEVIN_PHASE_TIMEOUT_HINTS, ...options.phaseTimeoutHints },
      }).pipe(
        Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, childProcessSpawner)),
      ),
    );
    return yield* Effect.service(AcpSessionRuntime).pipe(Effect.provide(acpContext));
  });

const isAcpRequestError = Schema.is(EffectAcpErrors.AcpRequestError);

/** ACP's `auth_required`, or Devin's own "not logged in": the CLI has no usable login. */
export function isDevinSignInRequiredError(error: unknown): boolean {
  if (!isAcpRequestError(error)) return false;
  return error.code === -32000 || /not (?:logged|signed) in/i.test(error.errorMessage);
}

/** `devin auth status` output that says there is no login. */
export function devinAuthStatusSignedOut(input: {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}): boolean {
  return (
    input.code !== 0 ||
    /not (?:currently )?(?:logged|signed) in|no (?:stored )?credentials/i.test(
      `${input.stdout}\n${input.stderr}`,
    )
  );
}

/** The agent's model id for a Ryco model slug; empty keeps the session's current model. */
export function resolveDevinAcpModelId(model: string | null | undefined): string {
  const trimmed = model?.trim() ?? "";
  return trimmed === DEVIN_DEFAULT_MODEL ? "" : trimmed;
}

/**
 * The modes a Devin session may report, most restrictive first per access level. Devin renamed
 * them over time (`code` became `normal`, `accept-edits` folded into Code and came back), so every
 * level lists its known ids and falls back to a more restrictive level, never a looser one.
 */
const DEVIN_MODE_IDS = {
  plan: ["plan"],
  normal: ["normal", "default", "code"],
  acceptEdits: ["accept-edits"],
  smart: ["smart"],
  bypass: ["bypass"],
} as const;

type DevinModeLevel = keyof typeof DEVIN_MODE_IDS;

const DEVIN_MODE_FALLBACKS: Record<Exclude<DevinModeLevel, "plan">, readonly DevinModeLevel[]> = {
  normal: ["normal"],
  acceptEdits: ["acceptEdits", "normal"],
  smart: ["smart", "acceptEdits", "normal"],
  bypass: ["bypass", "normal"],
};

export type DevinSessionModeResolution =
  | { readonly _tag: "keep" }
  | { readonly _tag: "set"; readonly modeId: string }
  | { readonly _tag: "unavailable"; readonly detail: string };

/**
 * The Devin session mode for a turn. Plan turns run in `plan`; otherwise the access mode picks
 * `normal` (approval required), `accept-edits`, `smart` (auto) or `bypass` (full access). A
 * session that reports no modes runs as the CLI started it. A session that reports modes but none
 * at least as restrictive as the requested level fails the turn instead of running looser.
 */
export function devinSessionMode(input: {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode | undefined;
  readonly modeState: AcpSessionModeState | undefined;
}): DevinSessionModeResolution {
  const modeState = input.modeState;
  if (!modeState || modeState.availableModes.length === 0) return { _tag: "keep" };
  const available = new Set(modeState.availableModes.map((mode) => mode.id));
  const levels: readonly DevinModeLevel[] =
    input.interactionMode === "plan"
      ? ["plan"]
      : DEVIN_MODE_FALLBACKS[
          input.runtimeMode === "auto-accept-edits"
            ? "acceptEdits"
            : input.runtimeMode === "auto"
              ? "smart"
              : input.runtimeMode === "full-access"
                ? "bypass"
                : "normal"
        ];
  for (const level of levels) {
    const modeId = DEVIN_MODE_IDS[level].find((id) => available.has(id));
    if (modeId !== undefined) {
      return modeId === modeState.currentModeId ? { _tag: "keep" } : { _tag: "set", modeId };
    }
  }
  return {
    _tag: "unavailable",
    detail: `Devin reported no ${input.interactionMode === "plan" ? "plan" : "matching"} mode for this turn (available: ${modeState.availableModes.map((mode) => mode.id).join(", ")}). Update the Devin CLI with \`devin update\`.`,
  };
}

/**
 * Switches the session's mode: through the `mode` session config option when Devin publishes one,
 * otherwise through ACP's `session/set_mode`.
 */
export const setDevinSessionMode = (input: {
  readonly runtime: Pick<
    AcpSessionRuntimeShape,
    "getConfigOptions" | "setConfigOption" | "request"
  >;
  readonly sessionId: string | undefined;
  readonly modeId: string;
}): Effect.Effect<void, EffectAcpErrors.AcpError> =>
  Effect.gen(function* () {
    const modeOption = (yield* input.runtime.getConfigOptions).find(
      (option) => option.category === "mode" && option.type === "select",
    );
    if (modeOption) {
      yield* input.runtime.setConfigOption(modeOption.id, input.modeId);
      return;
    }
    if (!input.sessionId) {
      return yield* new EffectAcpErrors.AcpRequestError({
        code: -32603,
        errorMessage: "The Devin session has no id to switch its mode.",
      });
    }
    yield* input.runtime.request("session/set_mode", {
      sessionId: input.sessionId,
      modeId: input.modeId,
    });
  });

/**
 * The permission option for a decision. "For this chat" takes an option that names the session;
 * Devin's other lasting grants (project, always) outlive the chat, so without a session option it
 * allows once instead.
 */
export function selectDevinPermissionOptionId(
  request: EffectAcpSchema.RequestPermissionRequest,
  decision: Exclude<ProviderApprovalDecision, "cancel">,
): string | undefined {
  const pick = (
    predicate: (option: EffectAcpSchema.RequestPermissionRequest["options"][number]) => boolean,
  ) => request.options.find(predicate)?.optionId.trim() || undefined;
  switch (decision) {
    case "accept":
      return pick((option) => option.kind === "allow_once");
    case "acceptForSession":
      return (
        pick(
          (option) =>
            option.kind === "allow_always" &&
            /session|chat/i.test(`${option.name} ${option.optionId}`),
        ) ?? pick((option) => option.kind === "allow_once")
      );
    case "decline":
      return pick((option) => option.kind === "reject_once");
  }
}

/** What full access answers on its own: the session grant when there is one, else once. */
export function selectDevinAutoApprovedPermissionOptionId(
  request: EffectAcpSchema.RequestPermissionRequest,
): string | undefined {
  return selectDevinPermissionOptionId(request, "acceptForSession");
}
