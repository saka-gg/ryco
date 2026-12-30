import { i18n } from "@ryco/client-runtime/i18n";
import { navigationTexts } from "./texts.ts";
import { implementFeature, type Feature } from "../../bridge/implement.ts";
import { navigationContract } from "./contract.ts";
import { lockedLinkPolicy, resolveLink } from "./model/links.ts";

export function navigationFeature(): Feature {
  return implementFeature(navigationContract, {
    topics: {
      texts: () => ({
        read: () => ({ state: navigationTexts(), lists: {} }),
        subscribe: i18n.subscribe,
      }),
    },
    commands: {
      resolveLink: ({ url }) => {
        const target = resolveLink(url);
        return { target, whileLocked: lockedLinkPolicy(url, target) };
      },
    },
  });
}
