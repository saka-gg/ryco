/**
 * The node's Linear connection (`LinearService.ts`), as the rest of the server sees it. The
 * implementation loads on first use (`LinearServiceDeferred.ts`).
 *
 * @module linear/LinearServiceTag
 */
import type {
  IssueDetail,
  IssueSummary,
  IssueTrackerError,
  LinearConnectionError,
  LinearConnectionSummary,
  LinearSaveApiKeyInput,
  WorkItemStateFilter,
} from "@ryco/contracts";
import { Context, type Effect } from "effect";

export interface LinearServiceShape {
  /** The connection as clients see it; reads Linear when a key is stored. */
  readonly getConnection: Effect.Effect<LinearConnectionSummary, LinearConnectionError>;
  /** Checks the key against Linear, then stores it. A rejected key is never stored. */
  readonly saveApiKey: (
    input: LinearSaveApiKeyInput,
  ) => Effect.Effect<LinearConnectionSummary, LinearConnectionError>;
  readonly removeApiKey: Effect.Effect<LinearConnectionSummary, LinearConnectionError>;
  /** Whether a key is stored, without reading Linear. */
  readonly isConfigured: Effect.Effect<boolean>;
  /** The workspace name from the last successful read, for labels. */
  readonly workspaceLabel: Effect.Effect<string | null>;
  readonly listIssues: (input: {
    readonly state: WorkItemStateFilter;
    readonly query?: string | undefined;
    readonly limit?: number | undefined;
    readonly teamKeys?: ReadonlyArray<string> | undefined;
  }) => Effect.Effect<ReadonlyArray<IssueSummary>, IssueTrackerError>;
  readonly getIssue: (key: string) => Effect.Effect<IssueDetail, IssueTrackerError>;
  readonly addComment: (input: {
    readonly key: string;
    readonly body: string;
  }) => Effect.Effect<IssueDetail, IssueTrackerError>;
}

export class LinearService extends Context.Service<LinearService, LinearServiceShape>()(
  "ryco/linear/LinearService",
) {}
