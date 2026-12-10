import * as Schema from "effect/Schema";
import { PositiveInt, TrimmedNonEmptyString, rejectExcessProperties } from "./baseSchemas.ts";
import {
  AGENT_CONTROL_PULL_REQUEST_BODY_MAX_CHARS,
  AGENT_CONTROL_PULL_REQUEST_CHAIN_MAX,
  AgentControlForgeId,
  AgentControlPullRequestBody,
  AgentControlPullRequestMergeMethod,
  AgentControlPullRequestUrl,
  AgentControlRequestId,
} from "./agentControl.ts";

/**
 * Private-session tools with which an agent reads the pull requests of its own chat (details,
 * reviews, failing CI logs) and proposes replies, updates, check re-runs and merges. Reads run
 * directly; every `ryco_propose_*` here creates a `pullRequestAction` request the user approves.
 * Like the link tool, they are not part of `AGENT_CONTROL_MCP_TOOLS` and never reach the
 * external endpoint.
 */
export const AGENT_CONTROL_PULL_REQUEST_MCP_TOOLS = {
  read: "ryco_read_pull_request",
  readCiLogs: "ryco_read_ci_logs",
  proposeRespond: "ryco_propose_pull_request_respond",
  proposeUpdate: "ryco_propose_pull_request_update",
  proposeCiRerun: "ryco_propose_ci_rerun",
  proposeMerge: "ryco_propose_pull_request_merge",
} as const;
export type AgentControlPullRequestMcpToolName =
  (typeof AGENT_CONTROL_PULL_REQUEST_MCP_TOOLS)[keyof typeof AGENT_CONTROL_PULL_REQUEST_MCP_TOOLS];

/** Lines of one job's log `ryco_read_ci_logs` returns by default, and at most. */
export const AGENT_CONTROL_CI_LOG_LINES_DEFAULT = 150;
export const AGENT_CONTROL_CI_LOG_LINES_MAX = 1_000;
/** Failing jobs `ryco_read_ci_logs` reads logs of at most per call. */
export const AGENT_CONTROL_CI_LOG_JOBS_MAX = 5;

/** Without `number` and `url`: the pull request of the chat's workspace. */
const target = {
  number: Schema.optional(PositiveInt),
  url: Schema.optional(AgentControlPullRequestUrl),
};
const CheckName = TrimmedNonEmptyString.check(Schema.isMaxLength(300));

export const AgentControlReadPullRequestSection = Schema.Literals([
  "body",
  "checks",
  "threads",
  "comments",
]);
export type AgentControlReadPullRequestSection = typeof AgentControlReadPullRequestSection.Type;

export const AgentControlReadPullRequestInput = Schema.Struct({
  ...target,
  include: Schema.optional(Schema.Array(AgentControlReadPullRequestSection)),
  includeResolved: Schema.optional(Schema.Boolean),
}).pipe(rejectExcessProperties);
export type AgentControlReadPullRequestInput = typeof AgentControlReadPullRequestInput.Type;

export const AgentControlReadCiLogsInput = Schema.Struct({
  ...target,
  check: Schema.optional(CheckName),
  maxLines: Schema.optional(
    PositiveInt.check(Schema.isLessThanOrEqualTo(AGENT_CONTROL_CI_LOG_LINES_MAX)),
  ),
}).pipe(rejectExcessProperties);
export type AgentControlReadCiLogsInput = typeof AgentControlReadCiLogsInput.Type;

export const AgentControlProposePullRequestRespondInput = Schema.Struct({
  requestId: AgentControlRequestId,
  ...target,
  reviewThreadId: Schema.optional(AgentControlForgeId),
  body: Schema.optional(AgentControlPullRequestBody),
  resolved: Schema.optional(Schema.Boolean),
}).pipe(rejectExcessProperties);
export type AgentControlProposePullRequestRespondInput =
  typeof AgentControlProposePullRequestRespondInput.Type;

export const AgentControlProposePullRequestUpdateInput = Schema.Struct({
  requestId: AgentControlRequestId,
  ...target,
  title: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(300))),
  body: Schema.optional(
    Schema.String.check(Schema.isMaxLength(AGENT_CONTROL_PULL_REQUEST_BODY_MAX_CHARS)),
  ),
  draft: Schema.optional(Schema.Boolean),
  state: Schema.optional(Schema.Literals(["open", "closed"])),
}).pipe(rejectExcessProperties);
export type AgentControlProposePullRequestUpdateInput =
  typeof AgentControlProposePullRequestUpdateInput.Type;

export const AgentControlProposeCiRerunInput = Schema.Struct({
  requestId: AgentControlRequestId,
  ...target,
  check: Schema.optional(CheckName),
}).pipe(rejectExcessProperties);
export type AgentControlProposeCiRerunInput = typeof AgentControlProposeCiRerunInput.Type;

/** One pull request of a chain merge, at the head the agent read. */
export const AgentControlPullRequestChainEntry = Schema.Struct({
  ...target,
  expectedHeadSha: AgentControlForgeId,
}).pipe(rejectExcessProperties);
export type AgentControlPullRequestChainEntry = typeof AgentControlPullRequestChainEntry.Type;

/**
 * One pull request (`expectedHeadSha`, optionally `stack` for a native stack), or with `chain` a
 * chain of ordinary pull requests, bottom first, each based on the one before's head branch.
 */
export const AgentControlProposePullRequestMergeInput = Schema.Struct({
  requestId: AgentControlRequestId,
  ...target,
  expectedHeadSha: Schema.optional(AgentControlForgeId),
  method: Schema.optional(AgentControlPullRequestMergeMethod),
  deleteBranch: Schema.optional(Schema.Boolean),
  stack: Schema.optional(Schema.Boolean),
  chain: Schema.optional(
    Schema.Array(AgentControlPullRequestChainEntry).check(
      Schema.isMinLength(2),
      Schema.isMaxLength(AGENT_CONTROL_PULL_REQUEST_CHAIN_MAX),
    ),
  ),
}).pipe(rejectExcessProperties);
export type AgentControlProposePullRequestMergeInput =
  typeof AgentControlProposePullRequestMergeInput.Type;
