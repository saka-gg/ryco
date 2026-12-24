import {
  beginOutboxForegroundDispatch,
  startOptimisticDispatch as start,
  type OptimisticDispatchInput as Input,
} from "@ryco/mobile-core/features/composer/delivery/optimisticSend";

import { newMessageId } from "../../lib/ids";
import { threadOutbox } from "../../state/threadOutbox";

export type OptimisticDispatchInput = Omit<Input, "messageId" | "beginForegroundDispatch"> &
  Partial<Pick<Input, "messageId" | "beginForegroundDispatch">>;

export const startOptimisticDispatch = (input: OptimisticDispatchInput) =>
  start({
    ...input,
    messageId: input.messageId ?? newMessageId(),
    beginForegroundDispatch:
      input.beginForegroundDispatch ?? beginOutboxForegroundDispatch(threadOutbox, input.threadRef),
  });
