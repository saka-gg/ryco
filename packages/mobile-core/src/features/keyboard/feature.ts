import { i18n } from "@ryco/client-runtime/i18n";
import { mobileProjectToolsMessages } from "@ryco/client-runtime/i18n/messages/mobileProjectTools";

import { implementFeature, type Feature } from "../../bridge/implement.ts";
import { keyboardContract } from "./contract.ts";
import { shortcutsAt } from "./model.ts";

export function keyboardFeature(): Feature {
  return implementFeature(keyboardContract, {
    topics: {
      shortcuts: (place) => ({
        read: () => {
          const t = i18n.translator(i18n.getSnapshot(), mobileProjectToolsMessages);
          return {
            state: {},
            lists: {
              shortcuts: shortcutsAt(place).map(({ id, key, action, title, position }) => ({
                id,
                key,
                action,
                position,
                title:
                  title === "chat"
                    ? t("keyboard.chat", { number: (position ?? 0) + 1 })
                    : t(`keyboard.${title}`),
              })),
            },
          };
        },
        subscribe: i18n.subscribe,
      }),
    },
    commands: {},
  });
}
