import type {
  AgentControlCreateThreadEntry,
  AgentControlExternalCreateTaskInput,
  AgentControlExternalIntegration,
  AgentControlExternalTaskId,
  AgentControlExternalTaskResult,
  AgentControlExternalWaitForTaskInput,
  AgentControlIntegrationId,
  AgentControlRequestId,
} from "@ryco/contracts";
import { Context } from "effect";
import type { Effect } from "effect";

import type { AgentControlExternalRepositoryError } from "../../persistence/Errors.ts";
import type {
  AgentControlExternalIntegrationError,
  AgentControlPlanValidationError,
} from "../Errors.ts";
import type { AgentControlProposalStoreError } from "./AgentControlProposalStore.ts";

export type AgentControlExternalTaskServiceError =
  | AgentControlExternalIntegrationError
  | AgentControlExternalRepositoryError
  | AgentControlPlanValidationError
  | AgentControlProposalStoreError;

export interface AgentControlExternalTaskServiceShape {
  readonly create: (input: {
    readonly integrationId: AgentControlIntegrationId;
    readonly request: AgentControlExternalCreateTaskInput;
  }) => Effect.Effect<AgentControlExternalTaskResult, AgentControlExternalTaskServiceError>;
  /**
   * Submits one thread for an integration the caller has just authorized (`authorizeTool`), with
   * the same scope and ceiling checks, idempotency and task limit as `create`. For a connected app
   * whose changes run without asking it starts at once; otherwise it waits for a person.
   */
  readonly submitTask: (input: {
    readonly integration: AgentControlExternalIntegration;
    readonly requestId: AgentControlRequestId;
    readonly entry: AgentControlCreateThreadEntry;
    /** What the approval card says first. Never prompt text, paths or credentials. */
    readonly promptSummary: string;
  }) => Effect.Effect<AgentControlExternalTaskResult, AgentControlExternalTaskServiceError>;
  readonly read: (input: {
    readonly integrationId: AgentControlIntegrationId;
    readonly taskId: AgentControlExternalTaskId;
  }) => Effect.Effect<AgentControlExternalTaskResult, AgentControlExternalTaskServiceError>;
  readonly wait: (input: {
    readonly integrationId: AgentControlIntegrationId;
    readonly request: AgentControlExternalWaitForTaskInput;
  }) => Effect.Effect<AgentControlExternalTaskResult, AgentControlExternalTaskServiceError>;
  readonly recoverCapacity: Effect.Effect<void, AgentControlExternalTaskServiceError>;
}

export class AgentControlExternalTaskService extends Context.Service<
  AgentControlExternalTaskService,
  AgentControlExternalTaskServiceShape
>()("ryco/agentControl/Services/AgentControlExternalTask") {}
