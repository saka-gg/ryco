import { EnvironmentId, ThreadId } from "@ryco/contracts/base-schemas";

import { implementFeature, type Feature } from "../../bridge/implement.ts";
import type { PhoneCore } from "../../runtime.ts";
import { notificationsContract } from "./contract.ts";
import {
  DEFAULT_NOTIFICATION_ACTION_ID,
  notificationRouteOf,
} from "./model/notificationActions.ts";
import { notificationService } from "./service.ts";
import { createAlertSettings } from "./settings.ts";

/** Which notifications this phone gets, and what a tap on one does (`docs/push-alerts.md`). */
export function notificationsFeature(core: PhoneCore): Feature {
  const service = notificationService(core);
  const settings = createAlertSettings(core, service);
  return implementFeature(notificationsContract, {
    topics: { settings: settings.topic },
    commands: {
      setOption: async ({ id, isOn }) => {
        await settings.setOption(id, isOn);
        return {};
      },
      showChat: ({ chat }) => {
        service.showChat(
          chat && {
            environmentId: EnvironmentId.make(chat.environmentId),
            threadId: ThreadId.make(chat.threadId),
          },
        );
        return {};
      },
      presentation: ({ remote, ...data }) => ({ shows: service.showsInFront({ remote, data }) }),
      respond: ({ responseId, actionId, text, shown, ...data }) => {
        const route = notificationRouteOf({
          actionIdentifier: actionId ?? DEFAULT_NOTIFICATION_ACTION_ID,
          userText: text ?? undefined,
          notification: { date: 0, request: { identifier: responseId, content: { data } } },
        });
        if (route === null) return { link: null };
        const { action } = route;
        return {
          link: service.respond(
            action?.kind === "approve" ? { ...route, action: { ...action, shown } } : route,
          ),
        };
      },
    },
  });
}
