/**
 * DevinAdapter — the Devin CLI (`devin acp`) through the shared ACP adapter (`makeAcpAdapter`):
 * models through the session's model option, the session mode set from the thread's access and
 * interaction modes before every turn, Devin's `ask_user_question` as a Ryco question (ACP form
 * elicitation), and Agent Control through the session's own MCP servers.
 *
 * @module DevinAdapter
 */
import {
  type DevinSettings,
  type ModelSelection,
  type ProviderInteractionMode,
  ProviderDriverKind,
  type ProviderSession,
  type RuntimeMode,
  type ThreadId,
} from "@ryco/contracts";
import * as Effect from "effect/Effect";

import type { AgentControlProviderBridge } from "../../agentControl/ProviderInjection.ts";
import { ProviderAdapterValidationError } from "../Errors.ts";
import { mapAcpToAdapterError } from "../acp/AcpAdapterSupport.ts";
import { registerAcpFormElicitation } from "../acp/AcpElicitation.ts";
import {
  applyAcpModelSelection,
  currentAcpModelIdFromSessionSetup,
} from "../acp/AcpModelSelection.ts";
import type { AcpSessionRuntimeShape } from "../acp/AcpSessionRuntime.ts";
import {
  devinSessionMode,
  makeDevinAcpRuntime,
  resolveDevinAcpModelId,
  selectDevinAutoApprovedPermissionOptionId,
  selectDevinPermissionOptionId,
  setDevinSessionMode,
} from "../acp/DevinAcpSupport.ts";
import {
  type AcpAdapterLiveOptions,
  type AcpModelState,
  type AcpSessionConfiguration,
  makeAcpAdapter,
} from "./AcpAdapter.ts";

const PROVIDER = ProviderDriverKind.make("devin");

export type DevinAdapterLiveOptions = Pick<
  AcpAdapterLiveOptions,
  "environment" | "nativeEventLogPath" | "nativeEventLogger" | "instanceId" | "processPriority"
> & {
  readonly agentControl?: AgentControlProviderBridge;
  readonly stdioProxy?: { readonly command: string; readonly entryPoint: string };
};

/**
 * Devin commands the composer does not offer: `/login` and `/logout` change the CLI's login for
 * every client on the node, which Ryco leaves to the terminal.
 */
export const DEVIN_HIDDEN_SLASH_COMMANDS: ReadonlySet<string> = new Set(["login", "logout"]);

export const DEVIN_REFUSED_SLASH_COMMANDS: ReadonlyMap<string, string> = new Map([
  [
    "login",
    "Sign the Devin CLI in from Settings → Providers, or run `devin auth login` in a terminal.",
  ],
  ["logout", "Sign the Devin CLI out in a terminal with `devin auth logout` instead of /logout."],
]);

function sessionIdFromResumeCursor(session: ProviderSession): string | undefined {
  const cursor = session.resumeCursor;
  if (typeof cursor !== "object" || cursor === null) return undefined;
  const sessionId = (cursor as { readonly sessionId?: unknown }).sessionId;
  return typeof sessionId === "string" && sessionId.trim() ? sessionId.trim() : undefined;
}

const configureDevinSession = (input: {
  readonly runtime: AcpSessionRuntimeShape;
  readonly threadId: ThreadId;
  readonly sessionId: string | undefined;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode | undefined;
  readonly modelSelection: ModelSelection | undefined;
  readonly currentModelId: string | undefined;
}) =>
  Effect.gen(function* () {
    const currentModelId = yield* applyAcpModelSelection({
      runtime: input.runtime,
      currentModelId: input.currentModelId,
      requestedModelId: resolveDevinAcpModelId(input.modelSelection?.model) || undefined,
      mapError: (cause) =>
        mapAcpToAdapterError(PROVIDER, input.threadId, "session/set_model", cause),
    });
    const mode = devinSessionMode({
      runtimeMode: input.runtimeMode,
      interactionMode: input.interactionMode,
      modeState: yield* input.runtime.getModeState,
    });
    if (mode._tag === "unavailable") {
      return yield* new ProviderAdapterValidationError({
        provider: PROVIDER,
        operation: "session/set_mode",
        issue: mode.detail,
      });
    }
    if (mode._tag === "set") {
      yield* setDevinSessionMode({
        runtime: input.runtime,
        sessionId: input.sessionId,
        modeId: mode.modeId,
      }).pipe(
        Effect.mapError((cause) =>
          mapAcpToAdapterError(PROVIDER, input.threadId, "session/set_mode", cause),
        ),
      );
    }
    return { model: currentModelId, currentModelId } satisfies AcpModelState;
  });

const devinSessionConfiguration: AcpSessionConfiguration = {
  start: ({ runtime, threadId, runtimeMode, modelSelection, started }) =>
    configureDevinSession({
      runtime,
      threadId,
      sessionId: started.sessionId,
      runtimeMode,
      interactionMode: undefined,
      modelSelection,
      currentModelId: currentAcpModelIdFromSessionSetup(started.sessionSetupResult),
    }),
  turn: ({ runtime, threadId, session, interactionMode, modelSelection, currentModelId }) =>
    configureDevinSession({
      runtime,
      threadId,
      sessionId: sessionIdFromResumeCursor(session),
      runtimeMode: session.runtimeMode,
      interactionMode,
      modelSelection,
      currentModelId,
    }),
};

export function makeDevinAdapter(settings: DevinSettings, options?: DevinAdapterLiveOptions) {
  const { agentControl, stdioProxy, ...adapterOptions } = options ?? {};
  return makeAcpAdapter({
    ...adapterOptions,
    provider: PROVIDER,
    normalizeModel: resolveDevinAcpModelId,
    respectPromptCapabilities: true,
    hiddenCommands: DEVIN_HIDDEN_SLASH_COMMANDS,
    refusedCommands: DEVIN_REFUSED_SLASH_COMMANDS,
    sessionConfiguration: devinSessionConfiguration,
    selectPermissionOptionId: selectDevinPermissionOptionId,
    selectAutoApprovedPermissionOptionId: selectDevinAutoApprovedPermissionOptionId,
    registerExtensions: (context) => registerAcpFormElicitation(context, "Devin"),
    agentControl: {
      bridge: agentControl,
      ...(stdioProxy ? { stdioProxy } : {}),
    },
    makeRuntime: (input) =>
      makeDevinAcpRuntime({
        ...input,
        devinSettings: settings,
        // Devin publishes its model as a session config option alongside thinking and speed.
        preferModelConfig: true,
        ...(adapterOptions.environment ? { environment: adapterOptions.environment } : {}),
      }),
    labels: {
      readyReason: "Devin ACP session ready",
      rollbackUnsupportedDetail: "Devin does not support conversation rollback.",
      userInputMethod: "session/elicitation",
    },
  });
}
