import { implementFeature, type Feature } from "../../bridge/implement.ts";
import type { PhoneCore } from "../../runtime.ts";
import { usageContract } from "./contract.ts";
import { toggleUsageProvider } from "./model/recordedUsagePresentation.ts";
import { statisticsTabParam } from "./model/statisticsRoute.ts";
import { createUsageScreen } from "./screen.ts";
import { createUsageSession } from "./session.ts";

export function usageFeature(core: PhoneCore): Feature {
  const session = createUsageSession(core);

  return implementFeature(usageContract, {
    topics: { screen: () => createUsageScreen(core, session) },
    commands: {
      openLink: ({ tab }) => {
        const view = statisticsTabParam(tab ?? undefined);
        if (view !== null) session.select({ view });
        return {};
      },
      selectView: ({ view }) => {
        session.select({ view });
        return {};
      },
      selectRange: ({ range }) => {
        session.select({ range });
        return {};
      },
      selectMachine: ({ machineId }) => {
        session.selectMachine(machineId);
        return {};
      },
      setFocused: ({ focused }) => {
        session.setFocused(focused);
        return {};
      },
      refresh: async (_payload, { signal }) => {
        await session.refresh(signal);
        return {};
      },
      toggleProvider: ({ provider }) => {
        session.narrowUsage((choices) => ({
          providers: toggleUsageProvider(choices.providers, provider),
        }));
        return {};
      },
      selectChartMetric: ({ metric }) => {
        session.narrowUsage(() => ({ metric }));
        return {};
      },
      selectBreakdown: ({ dimension }) => {
        session.narrowUsage(() => ({ breakdown: dimension }));
        return {};
      },
      showImportPage: ({ page }) => {
        session.narrowUsage(() => ({ importPage: page }));
        return {};
      },
      selectProject: ({ projectId }) => {
        session.narrowWork({ projectId });
        return {};
      },
      selectModel: ({ modelId }) => {
        session.narrowWork({ modelKey: modelId });
        return {};
      },
      selectWorkMetric: ({ metric }) => {
        session.narrowWork({ metric });
        return {};
      },
      resetCredits: ({ environmentId, instanceId, action }) => {
        session.resetCredits.run(environmentId, instanceId, action);
        return {};
      },
    },
  });
}
