import {
  deriveForkableReplyMessageIds,
  readThreadForkApi,
  type Thread,
} from "@ryco/client-runtime/state/threads";
import type { MessageId } from "@ryco/contracts";

import { derived } from "../../bridge/source.ts";
import { isThreadForkOffered } from "./model/forkDestinationModel.ts";
import type { ThreadReader, ThreadView } from "./reader.ts";
import type { ThreadServices } from "./services.ts";

const NONE: ReadonlySet<MessageId> = new Set();

/** The chat can be forked right now: the machine knows how, and takes a change from this phone. */
export const forkOffered = (services: ThreadServices, reader: ThreadReader, view: ThreadView) =>
  view.connected &&
  isThreadForkOffered({
    mutationReady: view.mutationReady,
    actionsDisabled: view.cached.actionsDisabled,
    serverCapability: view.config?.environment.capabilities.threadFork,
    forkApiAvailable: readThreadForkApi(services.readApi(reader.environmentId)) !== null,
  });

/** The replies "Fork from here" is offered on. */
export function createForkableReplies(services: ThreadServices, reader: ThreadReader) {
  const forkable = derived(
    (input: {
      readonly messages: Thread["messages"];
      readonly latestTurn: Thread["latestTurn"];
      readonly session: Thread["session"];
    }) => deriveForkableReplyMessageIds(input),
  );
  return (view: ThreadView): ReadonlySet<MessageId> => {
    const { chrome } = view;
    return chrome === undefined || !forkOffered(services, reader, view)
      ? NONE
      : forkable({
          messages: chrome.messages,
          latestTurn: chrome.latestTurn,
          session: chrome.session,
        });
  };
}
