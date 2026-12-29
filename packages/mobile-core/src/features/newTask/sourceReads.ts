import type { EnvironmentId, ProjectId } from "@ryco/contracts";
import { SourceControlIssueSummary } from "@ryco/contracts/source-control";
import { WorkItemSummary } from "@ryco/contracts/work-items";
import { KEY_SEP, type KeyedQueryEnabledInput, type WsRpcClient } from "@ryco/client-runtime/rpc";
import * as Schema from "effect/Schema";

import { createMobileQueryCache, runWithRetry } from "../../persistence/mobileQueryCache.ts";
import { schemaSavedQueryCodec } from "../../persistence/savedQueryCodec.ts";
import { PullRequestNodeOfflineError } from "../pullRequests/pullRequestReads.ts";

const LIST_LIMIT = 100;
const STALE_TIME_MS = 30_000;
/** Projects a person moves between while choosing. */
const RETAINED_KEY_LIMIT = 6;

interface TaskSourceInput {
  readonly environmentId: EnvironmentId | null;
  readonly projectId: ProjectId | null;
  readonly cwd: string | null;
  readonly enabled: boolean;
}
type EnabledInput = KeyedQueryEnabledInput<TaskSourceInput, "environmentId" | "projectId" | "cwd">;

const listOf = {
  staleTime: STALE_TIME_MS,
  retainedKeyLimit: RETAINED_KEY_LIMIT,
  isEnabled: (input: TaskSourceInput): input is EnabledInput =>
    input.enabled && input.environmentId !== null && input.projectId !== null && input.cwd !== null,
  buildKey: (input: TaskSourceInput) =>
    [input.environmentId, input.projectId, input.cwd].join(KEY_SEP),
  resolveEnvironmentId: (input: EnabledInput) => input.environmentId,
} as const;

/**
 * A project's open issues and work items, as New task offers them. The last answer is kept on the
 * phone, so the list shows at once and is read again behind it. Branches and pull requests come
 * from the reads their own screens use.
 */
export function createTaskSourceReads(
  readClient: (
    environmentId: EnvironmentId,
  ) => Pick<WsRpcClient, "sourceControl" | "workItems"> | null,
) {
  const cache = createMobileQueryCache("new-task-sources");
  const client = (environmentId: EnvironmentId) => {
    const live = readClient(environmentId);
    if (live === null) throw new PullRequestNodeOfflineError();
    return live;
  };
  return {
    issuesQuery: cache.defineQuery<
      TaskSourceInput,
      ReadonlyArray<SourceControlIssueSummary>,
      EnabledInput
    >({
      ...listOf,
      label: "issues",
      persist: schemaSavedQueryCodec(Schema.Array(SourceControlIssueSummary), 1),
      run: ({ environmentId, cwd }) =>
        runWithRetry(() =>
          client(environmentId).sourceControl.listIssues({
            cwd,
            state: "open",
            limit: LIST_LIMIT,
          }),
        ),
    }),
    workItemsQuery: cache.defineQuery<
      TaskSourceInput,
      ReadonlyArray<WorkItemSummary>,
      EnabledInput
    >({
      ...listOf,
      label: "work-items",
      persist: schemaSavedQueryCodec(Schema.Array(WorkItemSummary), 1),
      run: ({ environmentId, projectId }) =>
        runWithRetry(() =>
          client(environmentId).workItems.list({ projectId, state: "open", limit: LIST_LIMIT }),
        ),
    }),
  };
}

export type TaskSourceReads = ReturnType<typeof createTaskSourceReads>;
