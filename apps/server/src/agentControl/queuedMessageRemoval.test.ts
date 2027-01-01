import {
  AgentControlIntegrationId,
  MessageId,
  ThreadId,
  type AgentControlExternalIntegrationPrincipal,
  type AgentControlRemoveQueuedMessagesPlan,
  type QueuedFollowUp,
} from "@ryco/contracts";
import { Effect, Exit } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { removeQueuedMessages } from "./queuedMessageRemoval.ts";

const app = AgentControlIntegrationId.make("app");
const principal = {
  kind: "external-integration",
  integrationId: app,
} as AgentControlExternalIntegrationPrincipal;
const entry = (id: string, patch: Partial<QueuedFollowUp> = {}) =>
  ({
    messageId: MessageId.make(id),
    status: "queued",
    queuedByIntegration: app,
    ...patch,
  }) as QueuedFollowUp;
const plan = (
  scope: AgentControlRemoveQueuedMessagesPlan["scope"],
  ...ids: ReadonlyArray<string>
): AgentControlRemoveQueuedMessagesPlan => ({
  kind: "removeQueuedMessages",
  threadId: ThreadId.make("thread"),
  scope,
  messages: ids.map((id) => ({ messageId: MessageId.make(id), preview: "" })),
});

/** `looks`: the queue at each look; the removal succeeds at the last. */
const remove = async (
  asked: AgentControlRemoveQueuedMessagesPlan,
  looks: ReadonlyArray<ReadonlyArray<QueuedFollowUp>>,
  refusals = looks.length - 1,
) => {
  const commands: Array<object> = [];
  let look = 0;
  const exit = await Effect.runPromiseExit(
    removeQueuedMessages({
      plan: asked,
      principal,
      queued: Effect.sync(() => looks[Math.min(look++, looks.length - 1)]!),
      remove: (command) =>
        Effect.suspend(() => {
          commands.push(command);
          return commands.length <= refusals
            ? Effect.fail(new Error("refused"))
            : Effect.succeed({ sequence: 1 });
        }),
    }),
  );
  return { exit, commands };
};

describe("removeQueuedMessages", () => {
  it("leaves out what is being sent, what nobody named, and for `own` what others queued", async () => {
    const queue = [
      entry("mine"),
      entry("sending", { status: "steering" }),
      entry("theirs", { queuedByIntegration: undefined }),
      entry("unnamed"),
    ];
    const own = await remove(plan("own", "mine", "sending", "theirs"), [queue]);
    expect(own.exit).toEqual(Exit.succeed(["mine"]));
    expect(own.commands).toEqual([{ messageIds: ["mine"], queuedByIntegration: app }]);
    const everyone = await remove(plan("everyone", "mine", "sending", "theirs"), [queue]);
    expect(everyone.commands).toEqual([{ messageIds: ["mine", "theirs"], unsentOnly: true }]);
  });

  it("looks again when one was sent meanwhile, and reports only what it took out", async () => {
    const { exit, commands } = await remove(plan("own", "a", "b"), [
      [entry("a"), entry("b")],
      [entry("b")],
    ]);
    expect(exit).toEqual(Exit.succeed(["b"]));
    expect(commands).toHaveLength(2);
    expect((await remove(plan("own", "a"), [[entry("a")], []])).exit).toEqual(Exit.succeed([]));
  });

  it("fails when the refusal has another reason", async () => {
    const { exit, commands } = await remove(plan("own", "a"), [[entry("a")]], 1);
    expect(Exit.isFailure(exit)).toBe(true);
    expect(commands).toHaveLength(1);
  });
});
