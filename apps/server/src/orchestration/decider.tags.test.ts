import {
  CommandId,
  EventId,
  ProjectId,
  ProviderInstanceId,
  THREAD_TAGS_MAX_PER_THREAD,
  ThreadId,
  type OrchestrationCommand,
  type OrchestrationEvent,
  type OrchestrationReadModel,
} from "@ryco/contracts";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";

import { decideOrchestrationCommand } from "./decider.ts";
import { OrchestrationCommandInvariantError } from "./Errors.ts";
import { createEmptyReadModel, projectEvent } from "./projector.ts";

const AT = "2026-11-01T00:00:00.000Z";
const PROJECT = ProjectId.make("project-tags");
const THREAD = ThreadId.make("thread-tags");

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

type ThreadTagSet = Extract<OrchestrationCommand, { type: "thread.tag.set" }>;

let commandCount = 0;
const tagSet = (tag: string, tagged: boolean): ThreadTagSet => {
  commandCount += 1;
  return {
    type: "thread.tag.set",
    commandId: CommandId.make(`cmd-tag-${commandCount}`),
    threadId: THREAD,
    tag,
    tagged,
  };
};

const seed = Effect.gen(function* () {
  const base = yield* projectAll(createEmptyReadModel(AT), [
    {
      eventId: EventId.make("evt-project-tags"),
      aggregateKind: "project",
      aggregateId: PROJECT,
      type: "project.created",
      occurredAt: AT,
      commandId: CommandId.make("cmd-project-tags"),
      causationEventId: null,
      correlationId: null,
      metadata: {},
      payload: {
        projectId: PROJECT,
        title: "Tags",
        workspaceRoot: "/tmp/project-tags",
        defaultModelSelection: null,
        scripts: [],
        createdAt: AT,
        updatedAt: AT,
      },
    },
  ]);
  return yield* dispatch(base, {
    type: "thread.create",
    commandId: CommandId.make("cmd-create-thread-tags"),
    threadId: THREAD,
    projectId: PROJECT,
    title: "Tagged thread",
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

describe("decider thread.tag.set", () => {
  it.effect("records the whole tag list without touching updatedAt", () =>
    Effect.gen(function* () {
      const readModel = yield* seed;
      const updatedAt = threadOf(readModel).updatedAt;
      const events = yield* decide(readModel, tagSet("Client", true));
      assert.strictEqual(events.length, 1);
      const event = events[0]!;
      assert.strictEqual(event.type, "thread.tags-updated");
      assert.deepStrictEqual(event.payload, { threadId: THREAD, tags: ["Client"] });
      assert.notProperty(event.payload, "updatedAt");

      const tagged = yield* projectAll(readModel, events);
      assert.deepStrictEqual(threadOf(tagged).tags, ["Client"]);
      assert.strictEqual(threadOf(tagged).updatedAt, updatedAt);
    }),
  );

  it.effect("records nothing for a retry or the same tag in another case", () =>
    Effect.gen(function* () {
      const tagged = yield* dispatch(yield* seed, tagSet("Client", true));
      assert.deepStrictEqual(yield* decide(tagged, tagSet("Client", true)), []);
      assert.deepStrictEqual(yield* decide(tagged, tagSet("client", true)), []);
      assert.deepStrictEqual(yield* decide(tagged, tagSet("absent", false)), []);
    }),
  );

  it.effect("removes a tag case-insensitively and drops the field once none is left", () =>
    Effect.gen(function* () {
      let readModel = yield* dispatch(yield* seed, tagSet("Client", true));
      readModel = yield* dispatch(readModel, tagSet("demo", true));
      assert.deepStrictEqual(threadOf(readModel).tags, ["Client", "demo"]);
      readModel = yield* dispatch(readModel, tagSet("CLIENT", false));
      assert.deepStrictEqual(threadOf(readModel).tags, ["demo"]);
      readModel = yield* dispatch(readModel, tagSet("demo", false));
      assert.notProperty(threadOf(readModel), "tags");
    }),
  );

  it.effect("refuses a tag past the per-thread limit and a missing thread", () =>
    Effect.gen(function* () {
      let readModel = yield* seed;
      for (let index = 0; index < THREAD_TAGS_MAX_PER_THREAD; index += 1) {
        readModel = yield* dispatch(readModel, tagSet(`t${index}`, true));
      }
      const command = tagSet("one more", true);
      const error = yield* Effect.flip(decide(readModel, command));
      assert.instanceOf(error, OrchestrationCommandInvariantError);
      // Removing still works on a full thread.
      const removed = yield* dispatch(readModel, tagSet("t0", false));
      assert.strictEqual(threadOf(removed).tags?.length, THREAD_TAGS_MAX_PER_THREAD - 1);

      const missing = yield* Effect.flip(
        decide(readModel, { ...tagSet("x", true), threadId: ThreadId.make("thread-missing") }),
      );
      assert.instanceOf(missing, OrchestrationCommandInvariantError);
    }),
  );
});
