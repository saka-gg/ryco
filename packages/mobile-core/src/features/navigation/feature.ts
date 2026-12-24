import { implementFeature, type Feature } from "../../bridge/implement.ts";
import { navigationContract } from "./contract.ts";
import { lockedLinkPolicy, resolveLink } from "./model/links.ts";

export function navigationFeature(): Feature {
  return implementFeature(navigationContract, {
    topics: {},
    commands: {
      resolveLink: ({ url }) => {
        const target = resolveLink(url);
        return { target, whileLocked: lockedLinkPolicy(url, target) };
      },
    },
  });
}
