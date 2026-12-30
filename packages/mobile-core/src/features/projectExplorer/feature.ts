import { implementFeature, type Feature } from "../../bridge/implement.ts";
import type { PhoneCore } from "../../runtime.ts";
import { projectContext } from "../projects/context.ts";
import { projectExplorerContract } from "./contract.ts";
import { explorerText, projectExplorerTabs } from "./model.ts";

export function projectExplorerFeature(core: PhoneCore): Feature {
  const context = projectContext(core);
  return implementFeature(projectExplorerContract, {
    topics: {
      page: (params) => ({
        subscribe: context.subscribe,
        read: () => {
          const { project } = context.read(params);
          const t = explorerText();
          return {
            state: {
              title: project?.name ?? t("title"),
              action: t("show"),
              tabs: project ? projectExplorerTabs(t) : [],
              problem: project ? null : t("gone"),
              retry: t("retry"),
              taskHint: t("taskHint"),
            },
            lists: {},
          };
        },
      }),
    },
    commands: {},
  });
}
