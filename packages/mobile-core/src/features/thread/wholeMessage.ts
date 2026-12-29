import {
  loadWholeMessageText,
  MESSAGE_TEXT_PREVIEW_COPY,
} from "@ryco/client-runtime/state/session";
import { setWholeMessageText, useStore } from "@ryco/client-runtime/state/threads";
import type { MessageId } from "@ryco/contracts";

import { CommandFailure } from "../../bridge/implement.ts";
import type { ThreadReader } from "./reader.ts";
import type { ThreadServices } from "./services.ts";

/** Reads the whole of a very long message, of which the chat holds the start, into the chat. */
export async function readWholeMessage(
  services: ThreadServices,
  reader: ThreadReader,
  messageId: MessageId,
) {
  try {
    return await loadWholeMessageText({
      environmentId: reader.environmentId,
      threadId: reader.threadId,
      messageId,
      read: services.readApi(reader.environmentId)?.orchestration.getMessageText,
      apply: (text) =>
        useStore.setState((state) => setWholeMessageText(state, reader.ref, messageId, text)),
    });
  } catch (error) {
    throw new CommandFailure("failed", MESSAGE_TEXT_PREVIEW_COPY.failed, { cause: error });
  }
}
