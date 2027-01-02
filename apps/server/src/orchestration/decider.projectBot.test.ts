import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationCommand,
  type OrchestrationEvent,
  type OrchestrationReadModel,
} from "@ryco/contracts";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";

import { decideOrchestrationCommand } from "./decider.ts";
import { createEmptyReadModel, projectEvent } from "./projector.ts";

const AT = "2027-01-02T12:00:00.000Z";
const PROJECT = ProjectId.make("project-bots");
const OTHER_PROJECT = ProjectId.make("project-other");
const CHAT_PROJECT = ProjectId.make("project-chat");
const BOT = ThreadId.make("bot");
const CHAT = ThreadId.make("chat");
const SECOND = ThreadId.make("second");

let serial = 0;
const id = () => CommandId.make(`cmd-bot-${++serial}`);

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
    return "type" in result ? [result] : result;
  });
const dispatch = (readModel: OrchestrationReadModel, ...commands: OrchestrationCommand[]) =>
  Effect.gen(function* () {
    let next = readModel;
    for (const command of commands) next = yield* projectAll(next, yield* decide(next, command));
    return next;
  });
const refused = (readModel: OrchestrationReadModel, command: OrchestrationCommand) =>
  decide(readModel, command).pipe(
    Effect.flip,
    Effect.map((error) => error.detail),
  );

const createProject = (projectId: ProjectId, kind: "project" | "chat" = "project") =>
  ({
    type: "project.create",
    commandId: id(),
    projectId,
    kind,
    title: projectId,
    workspaceRoot: `/tmp/${projectId}`,
    projectMetadataDir: ".ryco",
    createdAt: AT,
  }) satisfies OrchestrationCommand;
const createThread = (threadId: ThreadId, projectId = PROJECT) =>
  ({
    type: "thread.create",
    commandId: id(),
    threadId,
    projectId,
    title: threadId,
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdAt: AT,
  }) satisfies OrchestrationCommand;
/** A first message, so that the thread is a used one; its turn is not running. */
const withMessage = (readModel: OrchestrationReadModel, threadId: ThreadId) =>
  projectAll(readModel, [
    {
      eventId: EventId.make(`evt-message-${threadId}`),
      aggregateKind: "thread",
      aggregateId: threadId,
      type: "thread.message-sent",
      occurredAt: AT,
      commandId: id(),
      causationEventId: null,
      correlationId: null,
      metadata: {},
      payload: {
        threadId,
        messageId: MessageId.make(`message-${threadId}`),
        role: "user",
        text: "Hello",
        turnId: null,
        streaming: false,
        createdAt: AT,
        updatedAt: AT,
      },
    },
  ]);

const setBot = (
  threadId: ThreadId,
  settings: { readonly paused?: boolean; readonly maxConcurrent?: number } = {},
  projectId = PROJECT,
): OrchestrationCommand => ({
  type: "project.bot.set",
  commandId: id(),
  projectId,
  threadId,
  ...settings,
});
const removeBot = (): OrchestrationCommand => ({
  type: "project.bot.remove",
  commandId: id(),
  projectId: PROJECT,
});
const join = (threadId: ThreadId, member = true): OrchestrationCommand => ({
  type: "thread.bot-membership.set",
  commandId: id(),
  threadId,
  member,
});
const on = (
  type: "thread.archive" | "thread.trash" | "thread.untrash" | "thread.delete",
  threadId: ThreadId,
): OrchestrationCommand => ({ type, commandId: id(), threadId });
const move = (threadId: ThreadId): OrchestrationCommand => ({
  type: "thread.project.move",
  commandId: id(),
  threadId,
  projectId: OTHER_PROJECT,
  expectedProjectId: PROJECT,
  createdAt: AT,
});

const threadOf = (readModel: OrchestrationReadModel, threadId: ThreadId) =>
  readModel.threads.find((thread) => thread.id === threadId)!;
const botOf = (readModel: OrchestrationReadModel, projectId = PROJECT) =>
  readModel.projects.find((project) => project.id === projectId)!.bot ?? null;

/** Three chats in one project, and two more projects. */
const unusedChats = Effect.gen(function* () {
  return yield* dispatch(
    createEmptyReadModel(AT),
    createProject(PROJECT),
    createProject(OTHER_PROJECT),
    createProject(CHAT_PROJECT, "chat"),
    createThread(BOT),
    createThread(CHAT),
    createThread(SECOND),
  );
});
/** The same, each with a message: only a used chat can be archived. */
const chats = Effect.gen(function* () {
  let model = yield* unusedChats;
  for (const threadId of [BOT, CHAT, SECOND]) model = yield* withMessage(model, threadId);
  return model;
});
/** The same, with a bot that has both other chats. */
const seeded = Effect.gen(function* () {
  return yield* dispatch(yield* chats, setBot(BOT), join(CHAT), join(SECOND));
});
/** A chat whose message waits for its turn cannot move, so these have none. */
const movable = Effect.gen(function* () {
  return yield* dispatch(yield* unusedChats, setBot(BOT), join(CHAT), join(SECOND));
});

describe("decider project bot", () => {
  it.effect("makes a chat the project's bot and keeps what a later change leaves out", () =>
    Effect.gen(function* () {
      const before = yield* chats;
      const model = yield* dispatch(before, setBot(BOT));
      const created = botOf(model)!;
      assert.deepEqual(
        { ...created, createdAt: "" },
        { threadId: BOT, createdAt: "", paused: false, maxConcurrent: 3 },
      );
      const changed = yield* dispatch(
        model,
        setBot(BOT, { maxConcurrent: 5 }),
        setBot(BOT, { paused: true }),
      );
      assert.deepEqual(botOf(changed), { ...created, paused: true, maxConcurrent: 5 });
      // Not activity: project lists and clients' expectedUpdatedAt keep their place.
      const updatedAt = (readModel: OrchestrationReadModel) =>
        readModel.projects.find((project) => project.id === PROJECT)?.updatedAt;
      assert.equal(updatedAt(changed), updatedAt(before));
      assert.deepEqual(yield* decide(changed, setBot(BOT, { paused: true })), []);
      assert.deepEqual(yield* decide(changed, setBot(BOT)), []);
    }),
  );

  it.effect("refuses a bot that is not a usable chat of the project, and a second one", () =>
    Effect.gen(function* () {
      const model = yield* chats;
      const inOther = ThreadId.make("in-other");
      const inChat = ThreadId.make("in-chat");
      const temporary = ThreadId.make("temporary");
      const more = yield* dispatch(
        model,
        createThread(inOther, OTHER_PROJECT),
        createThread(inChat, CHAT_PROJECT),
        {
          ...createThread(temporary),
          temporary: { afterMinutes: 30, onClose: false, onSettle: false },
        },
        on("thread.archive", CHAT),
        on("thread.trash", SECOND),
      );
      for (const [command, detail] of [
        [setBot(inOther), "This chat belongs to another project."],
        [setBot(inChat, {}, CHAT_PROJECT), "Only a project can have a bot."],
        [setBot(temporary), "Keep this chat first. A temporary one deletes itself."],
        [setBot(CHAT), "Take this chat out of the archive first."],
        [setBot(SECOND), "This chat was deleted."],
      ] as const) {
        assert.equal(yield* refused(more, command), detail);
      }
      assert.match(yield* refused(more, setBot(ThreadId.make("missing"))), /does not exist/u);
      assert.equal(
        yield* refused(yield* dispatch(model, setBot(BOT)), setBot(CHAT)),
        "This project already has a bot. Remove it first.",
      );
      assert.isNull(botOf(more));
    }),
  );

  it.effect("gives a chat to the bot and takes it back, each once", () =>
    Effect.gen(function* () {
      const model = yield* dispatch(yield* chats, setBot(BOT));
      const before = threadOf(model, CHAT);
      const joined = yield* dispatch(model, join(CHAT));
      const thread = threadOf(joined, CHAT);
      assert.deepEqual(
        { ...thread.withBot, since: "" },
        { since: "", addedBy: "user", requestId: null },
      );
      // Not activity: the chat keeps its place.
      assert.equal(thread.updatedAt, before.updatedAt);
      assert.deepEqual(yield* decide(joined, join(CHAT)), []);
      const left = yield* dispatch(joined, join(CHAT, false));
      assert.notProperty(threadOf(left, CHAT), "withBot");
      assert.deepEqual(yield* decide(left, join(CHAT, false)), []);
    }),
  );

  it.effect("refuses a chat that cannot be with the bot", () =>
    Effect.gen(function* () {
      const model = yield* chats;
      assert.equal(yield* refused(model, join(CHAT)), "This project has no bot.");
      const temporary = ThreadId.make("temporary");
      const withBot = yield* dispatch(
        model,
        setBot(BOT),
        {
          ...createThread(temporary),
          temporary: { afterMinutes: 30, onClose: false, onSettle: false },
        },
        on("thread.archive", CHAT),
        on("thread.trash", SECOND),
      );
      for (const [threadId, detail] of [
        [BOT, "This chat is the project's bot."],
        [temporary, "Keep this chat first. A temporary one deletes itself."],
        [CHAT, "Take this chat out of the archive first."],
        [SECOND, "This chat was deleted."],
      ] as const) {
        assert.equal(yield* refused(withBot, join(threadId)), detail);
      }
    }),
  );

  it.effect("gives every chat back when the bot is removed, and deletes none", () =>
    Effect.gen(function* () {
      // One is archived and one is in Trash: they must not come back with a later bot.
      const model = yield* dispatch(
        yield* seeded,
        on("thread.archive", CHAT),
        on("thread.trash", SECOND),
      );
      assert.isDefined(threadOf(model, CHAT).withBot);
      assert.isDefined(threadOf(model, SECOND).withBot);
      const removed = yield* dispatch(model, removeBot());
      assert.isNull(botOf(removed));
      for (const threadId of [BOT, CHAT, SECOND]) {
        assert.notProperty(threadOf(removed, threadId), "withBot");
      }
      assert.isNull(threadOf(removed, BOT).deletedAt);
      assert.deepEqual(yield* decide(removed, removeBot()), []);
      assert.equal(botOf(yield* dispatch(removed, setBot(BOT)))?.threadId, BOT);
    }),
  );

  for (const [name, before, leave] of [
    ["is archived", seeded, on("thread.archive", BOT)],
    ["goes to Trash", seeded, on("thread.trash", BOT)],
    ["moves to another project", movable, move(BOT)],
  ] as const) {
    it.effect(`removes the bot when its chat ${name}`, () =>
      Effect.gen(function* () {
        const model = yield* before;
        const events = yield* decide(model, leave);
        // The chat's own event last: a deletion must stay its thread's last word.
        assert.deepEqual(
          events.slice(0, 3).map((event) => event.type),
          [
            "project.meta-updated",
            "thread.bot-membership-updated",
            "thread.bot-membership-updated",
          ],
        );
        const left = yield* projectAll(model, events);
        assert.isNull(botOf(left));
        assert.isNull(botOf(left, OTHER_PROJECT));
        assert.isTrue(left.threads.every((thread) => thread.withBot === undefined));
      }),
    );
  }

  it.effect("removes a bot whose chat is deleted before its first message", () =>
    Effect.gen(function* () {
      const unused = ThreadId.make("unused");
      const model = yield* dispatch(yield* chats, createThread(unused), setBot(unused), join(CHAT));
      const events = yield* decide(model, on("thread.delete", unused));
      assert.equal(events.at(-1)?.type, "thread.deleted");
      const deleted = yield* projectAll(model, events);
      assert.isNull(botOf(deleted));
      assert.isUndefined(threadOf(deleted, CHAT).withBot);
    }),
  );

  it.effect("returns a restored bot chat as an ordinary one, and a restored chat to the bot", () =>
    Effect.gen(function* () {
      const model = yield* seeded;
      const back = yield* dispatch(model, on("thread.trash", CHAT), on("thread.untrash", CHAT));
      assert.isDefined(threadOf(back, CHAT).withBot);
      assert.equal(botOf(back)?.threadId, BOT);
      const bot = yield* dispatch(model, on("thread.trash", BOT), on("thread.untrash", BOT));
      assert.isNull(botOf(bot));
      assert.isNull(threadOf(bot, BOT).deletedAt);
    }),
  );

  it.effect("takes a chat out of the bot when it moves to another project", () =>
    Effect.gen(function* () {
      const moved = yield* dispatch(yield* movable, move(CHAT));
      assert.equal(threadOf(moved, CHAT).projectId, OTHER_PROJECT);
      assert.notProperty(threadOf(moved, CHAT), "withBot");
      assert.isDefined(threadOf(moved, SECOND).withBot);
      assert.equal(botOf(moved)?.threadId, BOT);
    }),
  );

  it.effect("ends the bot once when the whole project is removed", () =>
    Effect.gen(function* () {
      const model = yield* seeded;
      const events = yield* decide(model, {
        type: "project.delete",
        commandId: id(),
        projectId: PROJECT,
        force: true,
      });
      const cleared = events.filter(
        (event) => event.type === "project.meta-updated" && "bot" in event.payload,
      );
      assert.lengthOf(cleared, 1);
      assert.equal(events.at(-1)?.type, "project.deleted");
      const deleted = yield* projectAll(model, events);
      assert.isNull(botOf(deleted));
      assert.isTrue(deleted.threads.every((thread) => thread.withBot === undefined));
    }),
  );

  it.effect("never lets a bot or its unused chat become temporary", () =>
    Effect.gen(function* () {
      const bot = ThreadId.make("new-bot");
      const unused = ThreadId.make("unused");
      const model = yield* dispatch(
        yield* chats,
        createThread(bot),
        createThread(unused),
        setBot(bot),
        join(unused),
      );
      for (const threadId of [bot, unused]) {
        assert.equal(
          yield* refused(model, {
            type: "thread.temporary.set",
            commandId: id(),
            threadId,
            rule: { afterMinutes: 30, onClose: false, onSettle: false },
          }),
          "This chat is not temporary.",
        );
      }
    }),
  );

  it.effect("leaves commands that end no bot with exactly their own events", () =>
    Effect.gen(function* () {
      const model = yield* seeded;
      assert.deepEqual(
        (yield* decide(model, on("thread.archive", CHAT))).map((event) => event.type),
        ["thread.archived"],
      );
      assert.deepEqual(
        (yield* decide(yield* chats, on("thread.trash", BOT))).map((event) => event.type),
        ["thread.trashed"],
      );
    }),
  );
});
