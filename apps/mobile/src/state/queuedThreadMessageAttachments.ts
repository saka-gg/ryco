import { buildDispatchAttachments } from "@ryco/mobile-core/features/composer/delivery/dispatchAttachments";
import type { QueuedThreadMessage } from "@ryco/mobile-core/features/composer/model/threadOutboxModel";

export async function buildQueuedThreadMessageAttachments(
  message: Pick<QueuedThreadMessage, "attachments">,
) {
  return buildDispatchAttachments(message.attachments);
}
