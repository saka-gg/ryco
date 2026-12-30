import { i18n } from "@ryco/client-runtime/i18n";
import { mobileProjectToolsMessages } from "@ryco/client-runtime/i18n/messages/mobileProjectTools";

import { implementFeature, type Feature } from "../../bridge/implement.ts";
import { subscribeAll } from "../../bridge/source.ts";
import { threadTools } from "../thread/tools.ts";
import { keyboardContract } from "./contract.ts";
import { shortcutsAt } from "./model.ts";

export function keyboardFeature(): Feature {
  return implementFeature(keyboardContract, {
    topics: {
      shortcuts: ({ chat, ...place }) => {
        const tools = chat && threadTools(chat);
        return {
          read: () => {
            const t = i18n.translator(i18n.getSnapshot(), mobileProjectToolsMessages);
            return {
              state: {},
              lists: {
                shortcuts: shortcutsAt({ ...place, tools: tools?.read() ?? null }).map(
                  ({ id, key, shift, action, title, position }) => ({
                    id,
                    key,
                    shift,
                    action,
                    position,
                    title:
                      title === "chat"
                        ? t("keyboard.chat", { number: (position ?? 0) + 1 })
                        : t(`keyboard.${title}`),
                  }),
                ),
              },
            };
          },
          subscribe: (onChange) =>
            subscribeAll([i18n.subscribe, ...(tools ? [tools.subscribe] : [])], onChange),
        };
      },
    },
    commands: {},
  });
}
