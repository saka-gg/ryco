/**
 * The Issues page's one tracker over a project's repository host, Jira link and Linear
 * (`IssueTrackerService.ts`), as the rest of the server sees it. The implementation loads on
 * first use (`IssueTrackerServiceDeferred.ts`).
 *
 * @module issueTracker/IssueTrackerServiceTag
 */
import type {
  IssueDetail,
  IssuesAddCommentInput,
  IssuesGetInput,
  IssuesListInput,
  IssuesListResult,
  IssueTrackerError,
} from "@ryco/contracts";
import { Context, type Effect } from "effect";

export interface IssueTrackerServiceShape {
  readonly list: (input: IssuesListInput) => Effect.Effect<IssuesListResult, IssueTrackerError>;
  readonly get: (input: IssuesGetInput) => Effect.Effect<IssueDetail, IssueTrackerError>;
  readonly addComment: (
    input: IssuesAddCommentInput,
  ) => Effect.Effect<IssueDetail, IssueTrackerError>;
}

export class IssueTrackerService extends Context.Service<
  IssueTrackerService,
  IssueTrackerServiceShape
>()("ryco/issueTracker/IssueTrackerService") {}
