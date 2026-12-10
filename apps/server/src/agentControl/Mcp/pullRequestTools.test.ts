import { assert, describe, it } from "@effect/vitest";
import {
  AGENT_CONTROL_CAPABILITIES,
  AGENT_CONTROL_PULL_REQUEST_MCP_TOOLS as TOOLS,
  ProviderInstanceId,
  RuntimeSessionId,
  ThreadId,
  TurnId,
  type AgentControlActionPlan,
  type AgentControlCapability,
  type AgentControlMcpMutationResult,
} from "@ryco/contracts";
import { Effect, Option } from "effect";

import type { SourceControlProviderShape } from "../../sourceControl/SourceControlProvider.ts";
import type { AgentControlSessionRecord } from "../Services/AgentControlSessionRegistry.ts";
import { withPullRequestTools } from "./pullRequestTools.ts";
import type { AgentControlMcpTools } from "./tools.ts";

const now = "2026-12-09T08:00:00.000Z";
const HEAD = "a".repeat(40);

const session = (
  capabilities: ReadonlyArray<AgentControlCapability> = [
    AGENT_CONTROL_CAPABILITIES.read,
    AGENT_CONTROL_CAPABILITIES.managePullRequests,
  ],
): AgentControlSessionRecord => ({
  sessionId: "lease-thread-caller",
  issuedAt: now,
  threadId: ThreadId.make("thread-caller"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  runtimeSessionId: RuntimeSessionId.make("runtime-caller"),
  grantedCapabilities: capabilities,
  injectionMode: "codex-http",
});

const detail = {
  provider: "github",
  number: 12,
  title: "Ship it",
  url: "https://github.com/acme/app/pull/12",
  baseRefName: "main",
  headRefName: "feature",
  state: "open",
  updatedAt: Option.none(),
  headSha: HEAD,
  body: "",
  comments: [],
  truncated: false,
  checkRollup: [],
  mergeCapabilities: { merge: true, squash: false, rebase: false },
};

const harness = (
  input: { readonly authority?: boolean; readonly existing?: AgentControlActionPlan } = {},
) => {
  const submitted: Array<{ readonly requestId: string; readonly plan: AgentControlActionPlan }> =
    [];
  const base: AgentControlMcpTools = {
    descriptors: [],
    descriptorsFor: () => Effect.succeed([]),
    hasTool: () => false,
    isWriteTool: () => false,
    callTool: () => Effect.die("not used"),
  };
  const provider = {
    kind: "github",
    // #12 on feature → main; #13 on feature-2 → feature (a chain above it).
    getChangeRequestDetail: (value: { readonly reference: string }) =>
      Effect.succeed(
        value.reference === "13"
          ? {
              ...detail,
              number: 13,
              url: "https://github.com/acme/app/pull/13",
              baseRefName: "feature",
              headRefName: "feature-2",
              headSha: "b".repeat(40),
            }
          : detail,
      ),
    getChangeRequestActivity: () =>
      Effect.succeed({
        provider: "github",
        number: 12,
        headSha: HEAD,
        viewer: null,
        timeline: [],
        timelineTruncated: false,
        reviewThreads: [],
        reviewThreadsTruncated: false,
        pendingReview: null,
      }),
  } as unknown as SourceControlProviderShape;
  const receipt = (
    requestId: string,
    replayed: boolean,
  ): typeof AgentControlMcpMutationResult.Encoded => ({
    receipt: {
      proposalId: `proposal-${requestId}`,
      requestId,
      actionKind: "pullRequestAction",
      planDigest: "0".repeat(64),
      riskTags: ["forge-write"],
      status: "pending-user-approval",
      createdAt: now,
      updatedAt: now,
      expiresAt: now,
      decidedAt: null,
      result: null,
    },
    replayed,
  });
  const tools = withPullRequestTools(base, {
    policy: {
      isEnabled: Effect.succeed(true),
      authorize: (request: {
        readonly grantedCapabilities: ReadonlyArray<AgentControlCapability>;
        readonly requiredCapability: AgentControlCapability;
      }) =>
        request.grantedCapabilities.includes(request.requiredCapability)
          ? Effect.void
          : Effect.fail(new Error("denied")),
    } as never,
    registry: {
      getTurnAuthority: (sessionId: string) =>
        Effect.succeed(
          input.authority === false
            ? Option.none()
            : Option.some({
                sessionId,
                threadId: ThreadId.make("thread-caller"),
                turnId: TurnId.make("turn-caller"),
                boundAt: now,
              }),
        ),
    },
    pullRequests: {
      resolve: (request) =>
        Effect.succeed({ cwd: "/repo", number: request.number ?? 12, url: null }),
      provider: () => Effect.succeed(provider),
    },
    submitMutation: (request) =>
      Effect.sync(() => {
        submitted.push({ requestId: request.requestId, plan: request.plan });
        return receipt(request.requestId, false);
      }),
    replay: (_session, requestId, belongs) =>
      input.existing === undefined
        ? Effect.succeed(Option.none())
        : belongs(input.existing)
          ? Effect.succeed(Option.some(receipt(requestId, true)))
          : Effect.fail({ reason: "Request ID was already used with a different plan." }),
  });
  return { tools, submitted };
};

const text = (result: { readonly content: ReadonlyArray<{ readonly text?: string }> }) =>
  result.content[0]?.text ?? "";

describe("pull request tools", () => {
  it.effect("are listed only with the pull request grant, and only proposals write", () =>
    Effect.gen(function* () {
      const { tools } = harness();
      const listed = yield* tools.descriptorsFor(session());
      assert.deepStrictEqual(
        listed.map((tool) => tool.name),
        Object.values(TOOLS),
      );
      assert.deepStrictEqual(
        yield* tools.descriptorsFor(session([AGENT_CONTROL_CAPABILITIES.read])),
        [],
      );
      assert.isFalse(tools.isWriteTool(TOOLS.read));
      assert.isFalse(tools.isWriteTool(TOOLS.readCiLogs));
      assert.isTrue(tools.isWriteTool(TOOLS.proposeMerge));
      assert.isTrue(tools.isWriteTool(TOOLS.proposeCiRerun));
    }),
  );

  it.effect("reads without turn authority", () =>
    Effect.gen(function* () {
      const result = yield* harness({ authority: false }).tools.callTool(session(), TOOLS.read, {});
      assert.isUndefined(result.isError);
      assert.include(text(result), `"headSha":"${HEAD}"`);
    }),
  );

  it.effect("submits a merge as a pullRequestAction request for the caller's chat", () =>
    Effect.gen(function* () {
      const { tools, submitted } = harness();
      const result = yield* tools.callTool(session(), TOOLS.proposeMerge, {
        requestId: "merge-1",
        expectedHeadSha: HEAD,
      });
      assert.isUndefined(result.isError);
      assert.deepStrictEqual(submitted, [
        {
          requestId: "merge-1",
          plan: {
            kind: "pullRequestAction",
            threadId: ThreadId.make("thread-caller"),
            pullRequest: { number: 12, url: detail.url, title: "Ship it" },
            action: {
              kind: "merge",
              method: "merge",
              expectedHeadSha: HEAD,
              deleteBranch: false,
              stackLayersBelow: [],
            },
          },
        },
      ]);
    }),
  );

  it.effect("submits a chain merge, bottom first, as a pullRequestAction request", () =>
    Effect.gen(function* () {
      const { tools, submitted } = harness();
      const chain = [
        { number: 12, expectedHeadSha: HEAD },
        { number: 13, expectedHeadSha: "b".repeat(40) },
      ];
      const result = yield* tools.callTool(session(), TOOLS.proposeMerge, {
        requestId: "chain-1",
        chain,
      });
      assert.isUndefined(result.isError);
      assert.deepStrictEqual(submitted, [
        {
          requestId: "chain-1",
          plan: {
            kind: "pullRequestAction",
            threadId: ThreadId.make("thread-caller"),
            pullRequest: { number: 12, url: detail.url, title: "Ship it" },
            action: {
              kind: "mergeChain",
              method: "merge",
              deleteBranch: false,
              pullRequests: [
                {
                  number: 12,
                  url: detail.url,
                  title: "Ship it",
                  headRefName: "feature",
                  baseRefName: "main",
                  expectedHeadSha: HEAD,
                },
                {
                  number: 13,
                  url: "https://github.com/acme/app/pull/13",
                  title: "Ship it",
                  headRefName: "feature-2",
                  baseRefName: "feature",
                  expectedHeadSha: "b".repeat(40),
                },
              ],
            },
          },
        },
      ]);

      const mixed = yield* tools.callTool(session(), TOOLS.proposeMerge, {
        requestId: "chain-2",
        chain,
        expectedHeadSha: HEAD,
      });
      assert.strictEqual(
        text(mixed),
        "With chain, name every pull request and its head in chain only.",
      );
      const neither = yield* tools.callTool(session(), TOOLS.proposeMerge, {
        requestId: "merge-2",
      });
      assert.strictEqual(text(neither), "Pass expectedHeadSha, or chain for a chain.");
      const single = yield* tools.callTool(session(), TOOLS.proposeMerge, {
        requestId: "chain-3",
        chain: [chain[0]],
      });
      assert.isTrue(single.isError);
      assert.strictEqual(submitted.length, 1);
    }),
  );

  it.effect("refuses proposals without authority, a grant, or with another thread id", () =>
    Effect.gen(function* () {
      const args = { requestId: "comment-1", body: "Thanks" };
      const noTurn = yield* harness({ authority: false }).tools.callTool(
        session(),
        TOOLS.proposeRespond,
        args,
      );
      assert.strictEqual(text(noTurn), "Exact active-turn write authority is unavailable.");
      const denied = yield* harness().tools.callTool(
        session([AGENT_CONTROL_CAPABILITIES.read]),
        TOOLS.proposeRespond,
        args,
      );
      assert.strictEqual(text(denied), "Capability denied.");
      const { tools, submitted } = harness();
      const extra = yield* tools.callTool(session(), TOOLS.proposeRespond, {
        ...args,
        threadId: "thread-other",
      });
      assert.isTrue(extra.isError);
      assert.deepStrictEqual(submitted, []);
    }),
  );

  it.effect("answers a replayed request id with its receipt instead of a new request", () =>
    Effect.gen(function* () {
      const { tools, submitted } = harness({
        existing: {
          kind: "pullRequestAction",
          threadId: ThreadId.make("thread-caller"),
          pullRequest: { number: 12, url: null, title: null },
          action: { kind: "comment", body: "Thanks" },
        },
      });
      const result = yield* tools.callTool(session(), TOOLS.proposeRespond, {
        requestId: "comment-1",
        body: "Thanks",
      });
      assert.include(text(result), '"replayed":true');
      assert.deepStrictEqual(submitted, []);
    }),
  );
});
