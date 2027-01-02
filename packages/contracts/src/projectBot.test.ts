import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Schema } from "effect";

import {
  ClientOrchestrationCommand,
  OrchestrationEvent,
  OrchestrationProjectShell,
  OrchestrationThreadShell,
} from "./orchestration.ts";
import { PROJECT_BOT_MAX_CONCURRENT_LIMIT } from "./projectBot.ts";

const AT = "2027-01-02T12:00:00.000Z";
const projectShell = {
  id: "project",
  title: "Project",
  workspaceRoot: "/tmp/project",
  defaultModelSelection: null,
  scripts: [],
  createdAt: AT,
  updatedAt: AT,
};
const threadShell = {
  id: "thread",
  projectId: "project",
  title: "Thread",
  modelSelection: { instanceId: "codex", model: "gpt-5.4" },
  runtimeMode: "full-access",
  branch: null,
  worktreePath: null,
  latestTurn: null,
  createdAt: AT,
  updatedAt: AT,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  session: null,
  latestUserMessageAt: null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  hasActionableProposedPlan: false,
};
const bot = { threadId: "bot", createdAt: AT, paused: false, maxConcurrent: 3 };
const withBot = { since: AT, addedBy: "bot", requestId: "request" };

const decodeProject = Schema.decodeUnknownEffect(OrchestrationProjectShell);
const decodeThread = Schema.decodeUnknownEffect(OrchestrationThreadShell);
const decodeCommand = Schema.decodeUnknownEffect(ClientOrchestrationCommand);

describe("project bot contracts", () => {
  it.effect("reads shells of a server without bots as having none", () =>
    Effect.gen(function* () {
      assert.notProperty(yield* decodeProject(projectShell), "bot");
      assert.notProperty(yield* decodeThread(threadShell), "withBot");
      assert.isNull((yield* decodeProject({ ...projectShell, bot: null })).bot);
    }),
  );

  it.effect("never lets a later record fail a whole project or thread", () =>
    Effect.gen(function* () {
      assert.deepEqual<unknown>((yield* decodeProject({ ...projectShell, bot })).bot, bot);
      // A limit raised later still reads; only a command is held to this release's.
      assert.equal(
        (yield* decodeProject({ ...projectShell, bot: { ...bot, maxConcurrent: 40 } })).bot
          ?.maxConcurrent,
        40,
      );
      assert.isNull((yield* decodeProject({ ...projectShell, bot: { bots: [] } })).bot);
      assert.deepEqual<unknown>(
        (yield* decodeThread({ ...threadShell, withBot })).withBot,
        withBot,
      );
      // Still one of a bot's, so it does not turn up among the person's own.
      assert.equal(
        (yield* decodeThread({ ...threadShell, withBot: { ...withBot, addedBy: "automation" } }))
          .withBot?.addedBy,
        "user",
      );
    }),
  );

  it.effect("tells a thread that left its bot from one it cannot read", () =>
    Effect.gen(function* () {
      const read = (value: unknown) =>
        Schema.decodeUnknownEffect(OrchestrationEvent)({
          sequence: 1,
          eventId: "event",
          aggregateKind: "thread",
          aggregateId: "thread",
          occurredAt: AT,
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          type: "thread.bot-membership-updated",
          payload: { threadId: "thread", withBot: value },
        }).pipe(Effect.map(({ payload }) => (payload as { withBot: unknown }).withBot));
      assert.isNull(yield* read(null));
      assert.deepEqual(yield* read(withBot), withBot);
      assert.isNotNull(yield* read({ bots: [] }));
    }),
  );

  it.effect("accepts a bot's settings only within their limits", () =>
    Effect.gen(function* () {
      const set = (maxConcurrent: number) =>
        Effect.exit(
          decodeCommand({
            type: "project.bot.set",
            commandId: "command",
            projectId: "project",
            threadId: "bot",
            maxConcurrent,
          }),
        );
      for (const [value, accepted] of [
        [1, true],
        [PROJECT_BOT_MAX_CONCURRENT_LIMIT, true],
        [0, false],
        [PROJECT_BOT_MAX_CONCURRENT_LIMIT + 1, false],
        [1.5, false],
      ] as const) {
        assert.equal(Exit.isSuccess(yield* set(value)), accepted, String(value));
      }
    }),
  );
});
