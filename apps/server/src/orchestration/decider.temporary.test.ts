import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type OrchestrationCommand,
  type OrchestrationEvent,
  type OrchestrationReadModel,
  type TemporaryThreadRule,
} from "@ryco/contracts";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";

import { decideOrchestrationCommand } from "./decider.ts";
import { createEmptyReadModel, projectEvent } from "./projector.ts";

const AT = "2026-12-28T12:00:00.000Z";
const PROJECT = ProjectId.make("project-temporary");
const CHAT = ThreadId.make("chat");
const CHILD = ThreadId.make("child");
const RULE: TemporaryThreadRule = { afterMinutes: 30, onClose: false, onSettle: false };

let serial = 0;
const id = () => CommandId.make(`cmd-temporary-${++serial}`);

const projectAll = (
  readModel: OrchestrationReadModel,
  events: ReadonlyArray<Omit<OrchestrationEvent, "sequence">>,
) =>
  Effect.gen(function* () {
    let next = readModel;
    for (const event of events) {
      serial += 1;
      next = yield* projectEvent(next, { ...event, sequence: serial } as OrchestrationEvent);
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
const refused = (readModel: OrchestrationReadModel, command: OrchestrationCommand) =>
  decide(readModel, command).pipe(
    Effect.flip,
    Effect.map((error) => String((error as { readonly detail?: string }).detail)),
  );

const create = (threadId: ThreadId, temporary?: TemporaryThreadRule) =>
  ({
    type: "thread.create",
    commandId: id(),
    threadId,
    projectId: PROJECT,
    title: "A private question",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdAt: AT,
    ...(temporary === undefined ? {} : { temporary }),
  }) satisfies OrchestrationCommand;

const withProject = projectAll(createEmptyReadModel(AT), [
  {
    eventId: EventId.make("evt-project-temporary"),
    aggregateKind: "project",
    aggregateId: PROJECT,
    type: "project.created",
    occurredAt: AT,
    commandId: id(),
    causationEventId: null,
    correlationId: null,
    metadata: {},
    payload: {
      projectId: PROJECT,
      title: "Temporary",
      workspaceRoot: "/tmp/project-temporary",
      defaultModelSelection: null,
      scripts: [],
      createdAt: AT,
      updatedAt: AT,
    },
  },
]);

/** A temporary chat and a thread its agent started. */
const seeded = Effect.gen(function* () {
  const chat = yield* dispatch(yield* withProject, create(CHAT, RULE));
  return yield* dispatch(chat, {
    ...create(CHILD),
    type: "thread.delegated.create",
    parentThreadId: CHAT,
  });
});

const threadOf = (readModel: OrchestrationReadModel, threadId: ThreadId) =>
  readModel.threads.find((thread) => thread.id === threadId)!;

const remove = (
  reason: Extract<OrchestrationCommand, { type: "thread.temporary.delete" }>["reason"],
  createdAt = AT,
): OrchestrationCommand => ({
  type: "thread.temporary.delete",
  commandId: id(),
  threadId: CHAT,
  reason,
  createdAt,
});

const session = (
  readModel: OrchestrationReadModel,
  status: "running" | "ready",
): OrchestrationReadModel => ({
  ...readModel,
  threads: readModel.threads.map((thread) =>
    thread.id === CHAT
      ? {
          ...thread,
          session: {
            threadId: CHAT,
            status,
            providerName: "codex",
            runtimeMode: "full-access" as const,
            activeTurnId: status === "running" ? TurnId.make("turn") : null,
            lastError: null,
            updatedAt: AT,
          },
        }
      : thread,
  ),
});

describe("decider temporary chats", () => {
  it.effect("marks a chat in the commit that creates it, and what its agent starts with it", () =>
    Effect.gen(function* () {
      const events = yield* decide(yield* withProject, create(CHAT, RULE));
      assert.deepEqual(
        events.map((event) => event.type),
        ["thread.created", "thread.temporary-updated"],
      );
      assert.notProperty(events[0]!.payload, "temporary");
      const model = yield* seeded;
      assert.deepEqual(threadOf(model, CHAT).temporary, { rule: RULE, since: AT });
      assert.deepEqual(threadOf(model, CHILD).temporary, {
        rule: { afterMinutes: null, onClose: false, onSettle: false },
        since: AT,
        parentThreadId: CHAT,
      });
    }),
  );

  it.effect("makes an ordinary thread temporary only before its first message", () =>
    Effect.gen(function* () {
      const unused = yield* dispatch(yield* withProject, create(CHAT));
      const marked = yield* dispatch(unused, {
        type: "thread.temporary.set",
        commandId: id(),
        threadId: CHAT,
        rule: RULE,
      });
      assert.deepEqual(threadOf(marked, CHAT).temporary?.rule, RULE);

      const model = yield* dispatch(unused, {
        type: "thread.turn.start",
        commandId: id(),
        threadId: CHAT,
        message: {
          messageId: MessageId.make("message"),
          role: "user",
          text: "Hello",
          attachments: [],
        },
        runtimeMode: "full-access",
        interactionMode: "default",
        createdAt: AT,
      });
      assert.equal(
        yield* refused(model, {
          type: "thread.temporary.set",
          commandId: id(),
          threadId: CHAT,
          rule: RULE,
        }),
        "This chat is not temporary.",
      );
      assert.equal(yield* refused(model, remove("inactive")), "This chat is kept.");
    }),
  );

  it.effect("starts the time over with a new rule and forgets that it was closed", () =>
    Effect.gen(function* () {
      const closing = yield* dispatch(
        yield* dispatch(yield* seeded, {
          type: "thread.temporary.set",
          commandId: id(),
          threadId: CHAT,
          rule: { ...RULE, onClose: true },
        }),
        {
          type: "thread.temporary.close",
          commandId: id(),
          threadId: CHAT,
          closesAt: "2026-12-28T12:10:00.000Z",
        },
      );
      const before = threadOf(closing, CHAT);
      assert.equal(before.temporary?.closesAt, "2026-12-28T12:10:00.000Z");
      const model = yield* dispatch(closing, {
        type: "thread.temporary.set",
        commandId: id(),
        threadId: CHAT,
        rule: { ...RULE, afterMinutes: 5 },
      });
      const { temporary, updatedAt } = threadOf(model, CHAT);
      assert.equal(temporary?.rule.afterMinutes, 5);
      assert.notEqual(temporary?.since, AT);
      assert.isUndefined(temporary?.closesAt);
      // Not activity: the chat keeps its place.
      assert.equal(updatedAt, before.updatedAt);
    }),
  );

  it.effect("records a closing time only while the rule asks for one", () =>
    Effect.gen(function* () {
      const events = yield* decide(yield* seeded, {
        type: "thread.temporary.close",
        commandId: id(),
        threadId: CHAT,
        closesAt: AT,
      });
      assert.deepEqual(events, []);
    }),
  );

  it.effect("keeps the chat with the threads its agent started", () =>
    Effect.gen(function* () {
      const model = yield* dispatch(yield* seeded, {
        type: "thread.temporary.set",
        commandId: id(),
        threadId: CHAT,
        rule: null,
      });
      assert.isUndefined(threadOf(model, CHAT).temporary);
      assert.isUndefined(threadOf(model, CHILD).temporary);
      assert.equal(yield* refused(model, remove("inactive")), "This chat is kept.");
    }),
  );

  it.effect("deletes without Trash, once, and never while a turn runs", () =>
    Effect.gen(function* () {
      const model = yield* seeded;
      assert.equal(
        yield* refused(session(model, "running"), remove("closed")),
        "This chat is working.",
      );
      const events = yield* decide(session(model, "ready"), remove("inactive"));
      assert.equal(events.at(-1)?.type, "thread.deleted");
      const deleted = yield* projectAll(model, events);
      assert.equal(threadOf(deleted, CHAT).deletedAt, AT);
      assert.equal(yield* refused(deleted, remove("inactive")), "This chat was already deleted.");
    }),
  );
});
