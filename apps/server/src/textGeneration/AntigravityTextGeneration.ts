import type { AgentProcessPriorityShape } from "../provider/agentProcessPriority.ts";

import { type AntigravitySettings } from "@ryco/contracts";

import { makeAcpTextGeneration } from "./AcpTextGeneration.ts";
import {
  antigravityCurrentModelId,
  applyAntigravityModelSelection,
} from "../provider/acp/AntigravityAcpModels.ts";
import { makeAntigravityAcpRuntime } from "../provider/acp/AntigravityAcpSupport.ts";

/** Titles, commit messages and the like through a fresh `agy acp` session per request. */
export const makeAntigravityTextGeneration = (
  settings: AntigravitySettings,
  environment: NodeJS.ProcessEnv = process.env,
  options?: { readonly processPriority?: AgentProcessPriorityShape | undefined },
) =>
  makeAcpTextGeneration({
    label: "Antigravity",
    processPriority: options?.processPriority,
    makeRuntime: ({ cwd, childProcessSpawner, processPriority }) =>
      makeAntigravityAcpRuntime({
        antigravitySettings: settings,
        environment,
        ...(processPriority ? { processPriority } : {}),
        childProcessSpawner,
        cwd,
        clientInfo: { name: "ryco-git-text", version: "0.0.0" },
      }),
    applyModelSelection: ({ runtime, started, modelSelection }) =>
      applyAntigravityModelSelection({
        runtime,
        currentModelId: antigravityCurrentModelId(started.sessionSetupResult),
        modelSelection,
        mapError: (cause) => cause,
      }),
    sideQuestionUnsupportedDetail:
      "Antigravity does not provide an enforceable tool-free side question mode. Select Codex, Claude, or GitHub Copilot for side chat.",
  });
