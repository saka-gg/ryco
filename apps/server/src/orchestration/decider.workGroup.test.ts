import {
  CommandId,
  EnvironmentId,
  EventId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  WORK_GROUP_PEERS_MAX,
  type OrchestrationCommand,
  type OrchestrationEvent,
  type OrchestrationReadModel,
} from "@ryco/contracts";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";

import { decideOrchestrationCommand } from "./decider.ts";
import { createEmptyReadModel, projectEvent } from "./projector.ts";

const AT = "2026-11-01T00:00:00.000Z";
const PROJECT = ProjectId.make("project-work-group");
const THREAD = ThreadId.make("thread-work-group");

let sequence = 0;

const projectAll = (
  readModel: OrchestrationReadModel,
  events: ReadonlyArray<Omit<OrchestrationEvent, "sequence">>,
) =>
  Effect.gen(function* () {
    let next = readModel;
    for (const event of events) {
      sequence += 1;
      next = yield* projectEvent(next, { ...event, sequence } as OrchestrationEvent);
    }
    return next;
  });

const decide = (readModel: OrchestrationReadModel, command: OrchestrationCommand) =>
  Effect.gen(function* () {
    const result = yield* decideOrchestrationCommand({ readModel, command });
    return Array.isArray(result) ? result : [result];
  });

const dispatch = (readModel: OrchestrationReadModel, command: OrchestrationCommand) =>
  Effect.gen(function* () {
    return yield* projectAll(readModel, yield* decide(readModel, command));
  });

const seed = Effect.gen(function* () {
  const base = yield* projectAll(createEmptyReadModel(AT), [
    {
      eventId: EventId.make("evt-project-work-group"),
      aggregateKind: "project",
      aggregateId: PROJECT,
      type: "project.created",
      occurredAt: AT,
      commandId: CommandId.make("cmd-project-work-group"),
      causationEventId: null,
      correlationId: null,
      metadata: {},
      payload: {
        projectId: PROJECT,
        title: "Work group",
        workspaceRoot: "/tmp/project-work-group",
        defaultModelSelection: null,
        scripts: [],
        createdAt: AT,
        updatedAt: AT,
      },
    },
  ]);
  return yield* dispatch(base, {
    type: "thread.create",
    commandId: CommandId.make("cmd-create-thread-work-group"),
    threadId: THREAD,
    projectId: PROJECT,
    title: "Grouped thread",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdAt: AT,
  });
});

const threadOf = (readModel: OrchestrationReadModel) =>
  readModel.threads.find((thread) => thread.id === THREAD)!;

describe("decider work groups", () => {
  const startedBy = {
    environmentId: EnvironmentId.make("environment-laptop"),
    threadId: ThreadId.make("starter"),
    nodeLabel: "Laptop",
  };
  const record = (
    id: string,
    change: Omit<
      Extract<OrchestrationCommand, { type: "thread.work-group.record" }>,
      "type" | "commandId" | "threadId"
    >,
  ): OrchestrationCommand => ({
    type: "thread.work-group.record",
    commandId: CommandId.make(id),
    threadId: THREAD,
    ...change,
  });
  const rename = (id: string, title: string | null): OrchestrationCommand => ({
    type: "thread.work-group.rename",
    commandId: CommandId.make(id),
    threadId: THREAD,
    title,
  });

  it.effect("keeps the first starter and generated title, without touching updatedAt", () =>
    Effect.gen(function* () {
      const seeded = yield* seed;
      let model = yield* dispatch(seeded, record("starter", { startedBy }));
      model = yield* dispatch(model, record("title", { title: "Checkout rewrite" }));
      assert.deepEqual(threadOf(model).workGroup, { startedBy, title: "Checkout rewrite" });
      assert.strictEqual(threadOf(model).updatedAt, threadOf(seeded).updatedAt);
      const again = record("again", {
        startedBy: { ...startedBy, nodeLabel: "Other" },
        title: "Another title",
      });
      assert.deepEqual(yield* decide(model, again), []);
    }),
  );

  it.effect("notes each peer once and keeps the newest of too many", () =>
    Effect.gen(function* () {
      let model = yield* seed;
      for (let index = 0; index <= WORK_GROUP_PEERS_MAX; index += 1) {
        const peer = { threadId: ThreadId.make(`peer-${index}`) };
        model = yield* dispatch(model, record(`peer-${index}`, { peer }));
        assert.deepEqual(yield* decide(model, record(`peer-${index}-again`, { peer })), []);
      }
      const peers = threadOf(model).workGroup?.peers ?? [];
      assert.strictEqual(peers.length, WORK_GROUP_PEERS_MAX);
      assert.strictEqual(peers[0]?.threadId, `peer-${WORK_GROUP_PEERS_MAX}`);
    }),
  );

  it.effect("stores and clears an explicit rename without a generated title", () =>
    Effect.gen(function* () {
      let model = yield* dispatch(yield* seed, rename("rename-default", "My group"));
      assert.deepEqual(threadOf(model).workGroup, { customTitle: "My group" });
      assert.strictEqual(threadOf(model).title, "Grouped thread");
      model = yield* dispatch(model, rename("clear-default", null));
      assert.equal(threadOf(model).workGroup?.customTitle, undefined);
      assert.equal(threadOf(model).workGroup?.title, undefined);
      assert.strictEqual(threadOf(model).title, "Grouped thread");
    }),
  );

  it.effect("keeps a rename over the generated title until it is cleared", () =>
    Effect.gen(function* () {
      let model = yield* dispatch(yield* seed, rename("rename", "By hand"));
      model = yield* dispatch(model, record("late-title", { title: "Generated" }));
      assert.deepEqual(threadOf(model).workGroup, { customTitle: "By hand", title: "Generated" });
      model = yield* dispatch(model, rename("clear", null));
      assert.deepEqual(threadOf(model).workGroup, { title: "Generated" });
    }),
  );
});
