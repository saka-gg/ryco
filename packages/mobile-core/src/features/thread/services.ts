import { getEnvironmentServerConfigsSnapshot } from "@ryco/client-runtime/rpc";
import { createAgentControlSyncRegistry } from "@ryco/client-runtime/state/agentControl";
import { createActivityPayloadQuery } from "@ryco/client-runtime/state/session";
import {
  CommandId,
  MessageId,
  type EnvironmentId,
  type ThreadId,
} from "@ryco/contracts/base-schemas";

import { createEnvironmentApis } from "../../connection/environmentApis.ts";
import type { PhoneCore } from "../../runtime.ts";
import { threadComposerSeat } from "./composerPort.ts";
import type { PendingRename } from "./model/optimisticThreadActionsModel.ts";
import { createThreadSessionActions } from "./model/sessionActions.ts";
import { createAgentStops } from "./agentActions.ts";
import { createOverlay } from "./overlay.ts";
import type { ArtifactRead } from "./artifacts.ts";
import type { FindSession } from "./find.ts";
import type { ForkSession } from "./fork.ts";
import { createPageMessages } from "./pageMessages.ts";
import type { WatchChange } from "./pullRequestWatch.ts";

/** The host installs it (`host/polyfills/crypto.ts`); this package compiles without DOM types. */
declare const crypto: { readonly randomUUID: () => string };

/** A decision on its way, or what went wrong with it. */
export interface PendingAnswer {
  /** What was tapped; null once it failed. */
  readonly sending: string | null;
  readonly error: string | null;
  /** What came of it, shown until the request leaves. */
  readonly outcome?: string | undefined;
  /** The machine's delivery attempt the answer was given to. */
  readonly attemptId?: string | undefined;
}

export interface PendingBannerAction {
  /** The limit or turn it was raised under: it says nothing about a newer one. */
  readonly subject: string;
  readonly sending: string | null;
  readonly error: string | null;
}

/** What the chat's topics and commands share. */
function createThreadServices(core: PhoneCore) {
  const { supervisor } = core.registry.driver;
  const newId = () => crypto.randomUUID();
  const newCommandId = () => CommandId.make(newId());
  const newMessageId = () => MessageId.make(newId());
  const { ensure: requireApi, read: readApi } = createEnvironmentApis(supervisor);

  return {
    core,
    supervisor,
    composer: threadComposerSeat(core),
    newId,
    newCommandId,
    newMessageId,
    readApi,
    requireApi,
    /** This machine's own config, never the selected machine's. */
    readConfig: (environmentId: EnvironmentId) =>
      getEnvironmentServerConfigsSnapshot().get(environmentId) ?? null,
    actions: createThreadSessionActions({ newCommandId, newId }),
    agentControl: createAgentControlSyncRegistry({
      readSource: (environmentId) => {
        const source = readApi(environmentId)?.agentControl;
        return source === undefined
          ? null
          : { source, connection: supervisor.read(environmentId)?.client };
      },
      subscribeSourceChanges: (listener) => supervisor.subscribe(listener),
    }),
    stepPayloads: createActivityPayloadQuery({
      resolveGetActivityPayload: (environmentId) =>
        readApi(environmentId)?.orchestration.getActivityPayload,
    }).query,
    agentStops: createAgentStops(),
    pages: createPageMessages(newId),
    overlays: {
      /** Answers by `requestKey`. */
      answers: createOverlay<PendingAnswer>(),
      banners: createOverlay<PendingBannerAction>(),
      /** By scoped thread key. */
      renames: createOverlay<PendingRename>(),
      dismissedTurns: createOverlay<string>(),
      /** The header's one action at a time, and one plan implementation at a time. */
      busy: createOverlay<true>(),
      implementing: createOverlay<true>(),
      /** What the chat's open find bar looks for. */
      finds: createOverlay<FindSession>(),
      /** The artifacts read further back than the messages held. */
      artifacts: createOverlay<ArtifactRead>(),
      /** The open fork form, by its reply. */
      forks: createOverlay<ForkSession>(),
      /** A change of a pull request's watch, by `pullRequestWatchControlKey`. */
      watches: createOverlay<WatchChange>(),
    },
  };
}

export type ThreadServices = ReturnType<typeof createThreadServices>;

const servicesOf = new WeakMap<PhoneCore, ThreadServices>();

/** The core's one set: an answer given on a notification shows on the chat's card. */
export function threadServices(core: PhoneCore): ThreadServices {
  const known = servicesOf.get(core);
  if (known !== undefined) return known;
  const services = createThreadServices(core);
  servicesOf.set(core, services);
  return services;
}

/** One request's place in `overlays.answers`. */
export const requestKey = (
  environmentId: EnvironmentId,
  threadId: ThreadId,
  kind: "approval" | "question" | "secret" | "user-action" | "proposal",
  id: string,
) => JSON.stringify([environmentId, threadId, kind, id]);
