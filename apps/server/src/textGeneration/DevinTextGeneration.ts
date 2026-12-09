import type { AgentProcessPriorityShape } from "../provider/agentProcessPriority.ts";

import { type DevinSettings } from "@ryco/contracts";

import { makeAcpTextGeneration } from "./AcpTextGeneration.ts";
import {
  applyAcpModelSelection,
  currentAcpModelIdFromSessionSetup,
} from "../provider/acp/AcpModelSelection.ts";
import { makeDevinAcpRuntime, resolveDevinAcpModelId } from "../provider/acp/DevinAcpSupport.ts";

/** Titles, commit messages and the like through a fresh `devin acp` session per request. */
export const makeDevinTextGeneration = (
  settings: DevinSettings,
  environment: NodeJS.ProcessEnv = process.env,
  options?: { readonly processPriority?: AgentProcessPriorityShape | undefined },
) =>
  makeAcpTextGeneration({
    label: "Devin",
    processPriority: options?.processPriority,
    makeRuntime: ({ cwd, childProcessSpawner, processPriority }) =>
      makeDevinAcpRuntime({
        devinSettings: settings,
        environment,
        ...(processPriority ? { processPriority } : {}),
        childProcessSpawner,
        cwd,
        preferModelConfig: true,
        clientInfo: { name: "ryco-git-text", version: "0.0.0" },
      }),
    applyModelSelection: ({ runtime, started, modelSelection }) =>
      applyAcpModelSelection({
        runtime,
        currentModelId: currentAcpModelIdFromSessionSetup(started.sessionSetupResult),
        requestedModelId: resolveDevinAcpModelId(modelSelection.model) || undefined,
        mapError: (cause) => cause,
      }),
    sideQuestionUnsupportedDetail:
      "Devin does not provide an enforceable tool-free side question mode. Select Codex, Claude, or GitHub Copilot for side chat.",
  });
