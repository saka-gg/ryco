/**
 * The pull requests of an agent's own chat: `ryco_read_pull_request` and `ryco_read_ci_logs` read
 * through the node's source-control providers; `ryco_propose_pull_request_respond`, `_update`,
 * `ryco_propose_ci_rerun` and `ryco_propose_pull_request_merge` (one pull request, a native stack,
 * or a chain of ordinary pull requests: `pullRequestChainMerge.ts`) submit a `pullRequestAction`
 * request the user approves. Ported from T3 Code's pull request and CI tools (#26751, #26752,
 * #38973, #39901), which run their writes directly; here every write waits for the user.
 *
 * Trust boundary:
 * - the chat is always the caller's own (no thread id is taken); a named pull request must
 *   belong to a workspace of the chat's project, or to its own checkout's repository (the pull
 *   request watch's resolver);
 * - every tool needs the `pull-requests.manage` grant with Agent Control on; the proposals also
 *   need exact active-turn authority;
 * - proposals are never routine (`routineActions.ts`), whatever the chat's runtime mode;
 * - private sessions only: never installed on the external endpoint; loaded on first use
 *   (`withLazyAgentControlTools`).
 *
 * @module agentControl/Mcp/pullRequestTools
 */
import {
  AGENT_CONTROL_CAPABILITIES,
  AGENT_CONTROL_CI_LOG_LINES_DEFAULT,
  AGENT_CONTROL_CI_LOG_LINES_MAX,
  AGENT_CONTROL_PULL_REQUEST_BODY_MAX_CHARS,
  AGENT_CONTROL_PULL_REQUEST_CHAIN_MAX,
  AGENT_CONTROL_PULL_REQUEST_MCP_TOOLS as TOOLS,
  AgentControlProposeCiRerunInput,
  AgentControlProposePullRequestMergeInput,
  AgentControlProposePullRequestRespondInput,
  AgentControlProposePullRequestUpdateInput,
  AgentControlReadCiLogsInput,
  AgentControlReadPullRequestInput,
  type AgentControlActionPlan,
  type AgentControlMcpMutationResult,
  type AgentControlPullRequestActionPlan,
  type AgentControlRequestId,
  type TurnId,
} from "@ryco/contracts";
import { Effect, Option } from "effect";

import type { AgentControlPolicyShape } from "../Services/AgentControlPolicy.ts";
import type {
  AgentControlSessionRecord,
  AgentControlSessionRegistryShape,
} from "../Services/AgentControlSessionRegistry.ts";
import {
  ciRerunPlan,
  mergePlan,
  readCiLogs,
  readPullRequest,
  respondPlan,
  updatePlan,
  type PullRequestActionDeps,
} from "../pullRequestActions.ts";
import { mergeChainPlan } from "../pullRequestChainMerge.ts";
import type {
  AgentControlMcpToolDescriptor,
  AgentControlMcpToolResult,
  AgentControlMcpTools,
  submitAgentControlMutation,
} from "./tools.ts";
import { ToolFailure, decodeToolArgs } from "./toolFailure.ts";

const target = {
  number: { type: "integer", minimum: 1, description: "Default: this chat's pull request." },
  url: { type: "string", maxLength: 2048, pattern: "^https?://" },
};
const requestId = { type: "string", maxLength: 128 };
const RECEIPT_NOTE =
  "The user approves it in Ryco. Confirm with ryco_wait_for_control_request (waitFor terminal); the receipt's detail says what happened.";

const readDescriptor: AgentControlMcpToolDescriptor = {
  name: TOOLS.read,
  description:
    "Read a pull request of this chat (its workspace's by default) through Ryco's forge sign-in, instead of gh or glab: state, draft, branches, headSha, mergeability, review decision, stack layers, a checks summary and the unresolved review thread count. include adds body, checks (every check), threads (unresolved review threads with ids for ryco_propose_pull_request_respond; includeResolved adds resolved ones) and comments (conversation comments and reviews).",
  inputSchema: {
    type: "object",
    properties: {
      ...target,
      include: {
        type: "array",
        items: { type: "string", enum: ["body", "checks", "threads", "comments"] },
        maxItems: 4,
      },
      includeResolved: { type: "boolean" },
    },
    additionalProperties: false,
  },
};

const ciLogsDescriptor: AgentControlMcpToolDescriptor = {
  name: TOOLS.readCiLogs,
  description:
    "Read the end of the logs of the failing CI jobs on a pull request's head commit, with the steps that failed, instead of gh run view --log-failed. check names one job or workflow (also one that passed). Hosts without CI logs in Ryco say so.",
  inputSchema: {
    type: "object",
    properties: {
      ...target,
      check: { type: "string", minLength: 1, maxLength: 300 },
      maxLines: {
        type: "integer",
        minimum: 1,
        maximum: AGENT_CONTROL_CI_LOG_LINES_MAX,
        description: `Lines per job, from the end. Default ${AGENT_CONTROL_CI_LOG_LINES_DEFAULT}.`,
      },
    },
    additionalProperties: false,
  },
};

const bodyProperty = {
  type: "string",
  minLength: 1,
  maxLength: AGENT_CONTROL_PULL_REQUEST_BODY_MAX_CHARS,
};

const respondDescriptor: AgentControlMcpToolDescriptor = {
  name: TOOLS.proposeRespond,
  description: `Ask the user to post on a pull request of this chat: with reviewThreadId, a reply in that review thread and/or resolving (resolved true) or reopening it; without, a comment on the pull request. Nothing is posted until the user approves. ${RECEIPT_NOTE}`,
  inputSchema: {
    type: "object",
    properties: {
      requestId,
      ...target,
      reviewThreadId: { type: "string", minLength: 1, maxLength: 256 },
      body: bodyProperty,
      resolved: { type: "boolean" },
    },
    required: ["requestId"],
    additionalProperties: false,
  },
};

const updateDescriptor: AgentControlMcpToolDescriptor = {
  name: TOOLS.proposeUpdate,
  description: `Ask the user to change a pull request of this chat: title, body (the description; empty clears it), draft (false: ready for review), or state closed/open. ${RECEIPT_NOTE}`,
  inputSchema: {
    type: "object",
    properties: {
      requestId,
      ...target,
      title: { type: "string", minLength: 1, maxLength: 300 },
      body: { type: "string", maxLength: AGENT_CONTROL_PULL_REQUEST_BODY_MAX_CHARS },
      draft: { type: "boolean" },
      state: { type: "string", enum: ["open", "closed"] },
    },
    required: ["requestId"],
    additionalProperties: false,
  },
};

const ciRerunDescriptor: AgentControlMcpToolDescriptor = {
  name: TOOLS.proposeCiRerun,
  description: `Ask the user to re-run the failed CI jobs on a pull request's head commit (check: only the runs of that job or workflow), instead of gh run rerun. ${RECEIPT_NOTE}`,
  inputSchema: {
    type: "object",
    properties: {
      requestId,
      ...target,
      check: { type: "string", minLength: 1, maxLength: 300 },
    },
    required: ["requestId"],
    additionalProperties: false,
  },
};

const mergeDescriptor: AgentControlMcpToolDescriptor = {
  name: TOOLS.proposeMerge,
  description: `Ask the user to merge a pull request of this chat at expectedHeadSha (headSha from ryco_read_pull_request); it is refused if the head moves first. method defaults to squash where allowed. In a GitHub native stack, merging a layer lands every open layer below it in the same merge: pass stack true for that (merge the whole stack by naming its top layer), else merge the bottom layer. For a chain of ordinary pull requests, each based on the one before's head branch, pass chain instead of number, url and expectedHeadSha: every pull request bottom first, each with its headSha. Ryco merges them one by one into the bottom one's base, retargeting the next onto that base first, and stops at the first one that moved or cannot merge (checks failing or running, reviews missing, conflicts); the receipt says which merged. Never merge without the user asking for it. ${RECEIPT_NOTE}`,
  inputSchema: {
    type: "object",
    properties: {
      requestId,
      ...target,
      expectedHeadSha: { type: "string", minLength: 1, maxLength: 256 },
      method: { type: "string", enum: ["merge", "squash", "rebase"] },
      deleteBranch: {
        type: "boolean",
        description: "Delete the head branch after. Default false.",
      },
      stack: { type: "boolean" },
      chain: {
        type: "array",
        minItems: 2,
        maxItems: AGENT_CONTROL_PULL_REQUEST_CHAIN_MAX,
        description: "Bottom first. Not with number, url, expectedHeadSha or stack.",
        items: {
          type: "object",
          properties: {
            ...target,
            expectedHeadSha: { type: "string", minLength: 1, maxLength: 256 },
          },
          required: ["expectedHeadSha"],
          additionalProperties: false,
        },
      },
    },
    required: ["requestId"],
    additionalProperties: false,
  },
};

const READ_TOOLS = [readDescriptor, ciLogsDescriptor];
const PROPOSE_TOOLS = [respondDescriptor, updateDescriptor, ciRerunDescriptor, mergeDescriptor];
const OWNED = [...READ_TOOLS, ...PROPOSE_TOOLS];

const NO_AUTHORITY = "Exact active-turn write authority is unavailable.";

const textResult = (value: unknown): AgentControlMcpToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  structuredContent: value,
});
const errorResult = (text: string): AgentControlMcpToolResult => ({
  content: [{ type: "text", text }],
  isError: true,
});

type MutationResult = typeof AgentControlMcpMutationResult.Encoded;

export interface PullRequestToolDeps {
  readonly policy: Pick<AgentControlPolicyShape, "authorize" | "isEnabled">;
  readonly registry: Pick<AgentControlSessionRegistryShape, "getTurnAuthority">;
  readonly pullRequests: PullRequestActionDeps;
  readonly submitMutation: (
    input: Parameters<typeof submitAgentControlMutation>[1],
  ) => Effect.Effect<MutationResult, { readonly reason: string }>;
  /** The caller's earlier request of an id, matched by plan kind (`replayedAgentControlRequest`). */
  readonly replay?: (
    session: AgentControlSessionRecord,
    requestId: AgentControlRequestId,
    belongs: (plan: AgentControlActionPlan) => boolean,
  ) => Effect.Effect<Option.Option<MutationResult>, { readonly reason: string }>;
}

/** Private, provider-session tools only. Same wrapper pattern as the worktree handoff tools. */
export function withPullRequestTools(
  base: AgentControlMcpTools,
  deps: PullRequestToolDeps,
): AgentControlMcpTools {
  const capability = AGENT_CONTROL_CAPABILITIES.managePullRequests;
  const owns = (name: string) => OWNED.some((tool) => tool.name === name);
  const isPropose = (name: string) => PROPOSE_TOOLS.some((tool) => tool.name === name);

  const authorize = (session: AgentControlSessionRecord, name: string, turnId?: TurnId) =>
    deps.policy
      .authorize({
        principal: {
          kind: "provider-session",
          threadId: session.threadId,
          providerInstanceId: session.providerInstanceId,
          runtimeSessionId: session.runtimeSessionId,
          ...(turnId === undefined ? {} : { turnId }),
        },
        grantedCapabilities: session.grantedCapabilities,
        requiredCapability: capability,
        operation: `mcp:${name}`,
      })
      .pipe(
        Effect.mapError((error) =>
          error._tag === "AgentControlDisabledError"
            ? new ToolFailure("Agent Control is disabled.")
            : new ToolFailure("Capability denied."),
        ),
      );

  const writeAuthority = (session: AgentControlSessionRecord, name: string) =>
    Effect.gen(function* () {
      const authority = Option.filter(
        yield* deps.registry.getTurnAuthority(session.sessionId),
        (value) => value.sessionId === session.sessionId && value.threadId === session.threadId,
      );
      if (Option.isNone(authority)) return yield* Effect.fail(new ToolFailure(NO_AUTHORITY));
      yield* authorize(session, name, authority.value.turnId);
      return authority.value;
    });

  /** The caller's own pull request action for this chat (a replay of its request id). */
  const ownAction = (session: AgentControlSessionRecord) => (plan: AgentControlActionPlan) =>
    plan.kind === "pullRequestAction" && plan.threadId === session.threadId;

  /** Builds the plan from the host's current state and submits it for the user's approval. */
  const propose = (
    session: AgentControlSessionRecord,
    name: string,
    input: { readonly requestId: AgentControlRequestId },
    build: Effect.Effect<AgentControlPullRequestActionPlan, ToolFailure>,
  ) =>
    Effect.gen(function* () {
      const authority = yield* writeAuthority(session, name);
      if (deps.replay !== undefined) {
        const replayed = yield* deps
          .replay(session, input.requestId, ownAction(session))
          .pipe(Effect.mapError((error) => new ToolFailure(error.reason)));
        if (Option.isSome(replayed)) return textResult(replayed.value);
      }
      const plan = yield* build;
      return textResult(
        yield* deps
          .submitMutation({ session, authority, requestId: input.requestId, plan })
          .pipe(Effect.mapError((error) => new ToolFailure(error.reason))),
      );
    });

  const call = (
    session: AgentControlSessionRecord,
    name: string,
    args: unknown,
  ): Effect.Effect<AgentControlMcpToolResult, ToolFailure> => {
    const threadId = session.threadId;
    const pullRequests = deps.pullRequests;
    switch (name) {
      case TOOLS.read:
        return Effect.gen(function* () {
          yield* authorize(session, name);
          const input = yield* decodeToolArgs(AgentControlReadPullRequestInput, args);
          return textResult(yield* readPullRequest(pullRequests, threadId, input));
        });
      case TOOLS.readCiLogs:
        return Effect.gen(function* () {
          yield* authorize(session, name);
          const input = yield* decodeToolArgs(AgentControlReadCiLogsInput, args);
          return textResult(yield* readCiLogs(pullRequests, threadId, input));
        });
      case TOOLS.proposeRespond:
        return decodeToolArgs(AgentControlProposePullRequestRespondInput, args).pipe(
          Effect.flatMap((input) =>
            propose(session, name, input, respondPlan(pullRequests, threadId, input)),
          ),
        );
      case TOOLS.proposeUpdate:
        return decodeToolArgs(AgentControlProposePullRequestUpdateInput, args).pipe(
          Effect.flatMap((input) =>
            propose(session, name, input, updatePlan(pullRequests, threadId, input)),
          ),
        );
      case TOOLS.proposeCiRerun:
        return decodeToolArgs(AgentControlProposeCiRerunInput, args).pipe(
          Effect.flatMap((input) =>
            propose(session, name, input, ciRerunPlan(pullRequests, threadId, input)),
          ),
        );
      case TOOLS.proposeMerge:
        return decodeToolArgs(AgentControlProposePullRequestMergeInput, args).pipe(
          Effect.flatMap((input) => {
            const { chain, expectedHeadSha } = input;
            if (chain !== undefined) {
              return input.number !== undefined ||
                input.url !== undefined ||
                expectedHeadSha !== undefined ||
                input.stack !== undefined
                ? Effect.fail(
                    new ToolFailure(
                      "With chain, name every pull request and its head in chain only.",
                    ),
                  )
                : propose(
                    session,
                    name,
                    input,
                    mergeChainPlan(pullRequests, threadId, { ...input, chain }),
                  );
            }
            return expectedHeadSha === undefined
              ? Effect.fail(new ToolFailure("Pass expectedHeadSha, or chain for a chain."))
              : propose(
                  session,
                  name,
                  input,
                  mergePlan(pullRequests, threadId, { ...input, expectedHeadSha }),
                );
          }),
        );
      default:
        return Effect.fail(new ToolFailure("Unknown tool."));
    }
  };

  return {
    ...base,
    descriptors: [...base.descriptors, ...OWNED],
    descriptorsFor: (session) =>
      Effect.gen(function* () {
        const tools = yield* base.descriptorsFor(session);
        if (!(yield* deps.policy.isEnabled) || !session.grantedCapabilities.includes(capability)) {
          return tools;
        }
        return [...tools, ...OWNED];
      }),
    hasTool: (name) => owns(name) || base.hasTool(name),
    isWriteTool: (name) => isPropose(name) || base.isWriteTool(name),
    callTool: (session, name, args) =>
      owns(name)
        ? call(session, name, args).pipe(
            Effect.catch((error) => Effect.succeed(errorResult(error.reason))),
            Effect.catchCause(() =>
              Effect.succeed(errorResult("The pull request tool failed. Try again.")),
            ),
          )
        : base.callTool(session, name, args),
  };
}
