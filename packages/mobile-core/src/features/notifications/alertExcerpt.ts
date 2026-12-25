import type { ScopedThreadRef } from "@ryco/contracts";

import type { NotificationDevice } from "../../host/notificationDevice.ts";
import {
  alertExcerptPrompts,
  NO_ALERT_EXCERPT_PROMPTS,
  type AlertExcerptPrompts,
} from "./model/alertExcerpts.ts";

/**
 * What the last alert of a chat said it waits for, until the chat's live detail is there: the
 * extension left it on this phone. The live detail replaces it, and it is deleted.
 */
export function createAlertExcerpt(
  { pushKey }: Pick<NotificationDevice, "pushKey">,
  ref: ScopedThreadRef,
  onChange: () => void,
) {
  const { environmentId, threadId } = ref;
  let prompts = NO_ALERT_EXCERPT_PROMPTS;
  let live = false;
  let over = false;
  void pushKey
    ?.readAlertExcerpt?.(environmentId, threadId)
    .then((json) => {
      if (over || live || json === null) return;
      const found = alertExcerptPrompts({ json, environmentId, threadId, nowMs: Date.now() });
      if (found === null) return;
      prompts = found;
      onChange();
    })
    .catch(() => undefined);
  return {
    read: (): AlertExcerptPrompts => prompts,
    /** The chat's own cards take over for good. */
    replacedByLive: (): void => {
      if (live) return;
      live = true;
      prompts = NO_ALERT_EXCERPT_PROMPTS;
      void pushKey?.removeAlertExcerpt?.(environmentId, threadId).catch(() => undefined);
    },
    stop: (): void => {
      over = true;
    },
  };
}
