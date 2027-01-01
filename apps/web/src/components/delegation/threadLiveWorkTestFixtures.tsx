import { emptyAgentPanelModel } from "../../threadWorkspaceViewModel";
import type { ThreadLiveWork } from "./threadLiveWork";

/** Background work that outlived its turn, with nothing running; override any field. */
export function makeThreadLiveWork(overrides: Partial<ThreadLiveWork> = {}): ThreadLiveWork {
  return {
    agentPanelModel: emptyAgentPanelModel(),
    work: { tasks: [], detailsOmitted: false },
    liveness: "monitoring",
    connected: true,
    mutationReady: true,
    stoppingAll: false,
    onStopAll: () => {},
    onStopTask: async () => {},
    onOpenAgents: () => {},
    onOpenAgent: () => {},
    ...overrides,
  };
}
