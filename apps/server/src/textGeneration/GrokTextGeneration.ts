import type { AgentProcessPriorityShape } from "../provider/agentProcessPriority.ts";

import { type GrokSettings } from "@ryco/contracts";

import { makeAcpTextGeneration } from "./AcpTextGeneration.ts";
import {
  applyGrokAcpModelSelection,
  currentGrokModelIdFromSessionSetup,
  makeGrokAcpRuntime,
  resolveGrokAcpBaseModelId,
} from "../provider/acp/GrokAcpSupport.ts";

export const makeGrokTextGeneration = (
  grokSettings: GrokSettings,
  environment: NodeJS.ProcessEnv = process.env,
  options?: { readonly processPriority?: AgentProcessPriorityShape | undefined },
) =>
  makeAcpTextGeneration({
    label: "Grok",
    processPriority: options?.processPriority,
    makeRuntime: ({ cwd, childProcessSpawner, processPriority }) =>
      makeGrokAcpRuntime({
        grokSettings,
        environment,
        ...(processPriority ? { processPriority } : {}),
        childProcessSpawner,
        cwd,
        clientInfo: { name: "ryco-git-text", version: "0.0.0" },
      }),
    applyModelSelection: ({ runtime, started, modelSelection }) =>
      applyGrokAcpModelSelection({
        runtime,
        currentModelId: currentGrokModelIdFromSessionSetup(started.sessionSetupResult),
        requestedModelId: resolveGrokAcpBaseModelId(modelSelection.model),
        mapError: (cause) => cause,
      }),
    sideQuestionUnsupportedDetail:
      "Grok does not provide an enforceable tool-free side question mode. Select Codex, Claude, or GitHub Copilot for side chat.",
  });
