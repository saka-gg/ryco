/**
 * The Jira work item service's tag and shape. The service (`JiraWorkItemService.ts`, the Jira REST
 * client and its mapping) loads on first use (`JiraWorkItemServiceDeferred.ts`).
 *
 * @module JiraWorkItemServiceTag
 */
import type {
  WorkItemAddCommentInput,
  WorkItemDetail,
  WorkItemEditCommentInput,
  WorkItemGetInput,
  WorkItemListInput,
  WorkItemListProjectsInput,
  WorkItemListTransitionsInput,
  WorkItemProject,
  WorkItemProviderError,
  WorkItemSearchInput,
  WorkItemSummary,
  WorkItemTransition,
  WorkItemTransitionInput,
  WorkItemUpdateInput,
} from "@ryco/contracts";
import { Context, type Effect } from "effect";

export interface JiraWorkItemServiceShape {
  readonly list: (
    input: WorkItemListInput,
  ) => Effect.Effect<ReadonlyArray<WorkItemSummary>, WorkItemProviderError>;
  readonly listProjects: (
    input: WorkItemListProjectsInput,
  ) => Effect.Effect<ReadonlyArray<WorkItemProject>, WorkItemProviderError>;
  readonly search: (
    input: WorkItemSearchInput,
  ) => Effect.Effect<ReadonlyArray<WorkItemSummary>, WorkItemProviderError>;
  readonly get: (input: WorkItemGetInput) => Effect.Effect<WorkItemDetail, WorkItemProviderError>;
  readonly addComment: (
    input: WorkItemAddCommentInput,
  ) => Effect.Effect<WorkItemDetail, WorkItemProviderError>;
  readonly editComment: (
    input: WorkItemEditCommentInput,
  ) => Effect.Effect<WorkItemDetail, WorkItemProviderError>;
  readonly update: (
    input: WorkItemUpdateInput,
  ) => Effect.Effect<WorkItemDetail, WorkItemProviderError>;
  readonly listTransitions: (
    input: WorkItemListTransitionsInput,
  ) => Effect.Effect<ReadonlyArray<WorkItemTransition>, WorkItemProviderError>;
  readonly transition: (
    input: WorkItemTransitionInput,
  ) => Effect.Effect<WorkItemDetail, WorkItemProviderError>;
}

export class JiraWorkItemService extends Context.Service<
  JiraWorkItemService,
  JiraWorkItemServiceShape
>()("ryco/atlassian/JiraWorkItemService") {}
