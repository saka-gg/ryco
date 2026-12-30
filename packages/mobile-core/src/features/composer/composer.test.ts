import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { eventually } from "../../../test/support/eventually.ts";
import { createFakeChat } from "../../../test/support/fakeChat.ts";
import { startFakeHost } from "../../../test/support/fakeHost.ts";
import type { chatsContract } from "../chats/contract.ts";
import type { threadContract } from "../thread/contract.ts";
import type { composerContract } from "./contract.ts";
import type { DraftComposerAttachment } from "./model/draftAttachments.ts";
import { holdReturnedMessage } from "./threadPort.ts";
import { optimisticUserMessagesStore } from "./delivery/optimisticUserMessages.ts";

type Topics = (typeof composerContract)["topics"];
type ThreadTopics = (typeof threadContract)["topics"];

let host: ReturnType<typeof startFakeHost>;
let chat: ReturnType<typeof createFakeChat>;

beforeEach(() => {
  chat = createFakeChat();
  host = startFakeHost();
});
afterEach(() => {
  host.dispose();
  chat.dispose();
});

/** The topics of the chat's composer, read by name. */
const open = async () => {
  const ids = Object.fromEntries(
    (["draft", "chat", "queue", "suggestions"] as const).map((name) => [
      name,
      host.subscribe(`composer.${name}`, chat.params),
    ]),
  );
  const questions = host.subscribe("composer.questions", {});
  const view = {
    draft: () => host.value<Topics["draft"]>(ids.draft!),
    chat: () => host.value<Topics["chat"]>(ids.chat!).state,
    queue: () => host.value<Topics["queue"]>(ids.queue!),
    suggestions: () => host.value<Topics["suggestions"]>(ids.suggestions!),
    questions: () => host.value<Topics["questions"]>(questions).lists.open,
  };
  await eventually(() => expect(view.draft().state.loaded).toBe(true));
  return view;
};

const run = async (name: string, payload: Record<string, unknown> = {}) => {
  const answer = await host.run(`composer.${name}`, { ...chat.params, ...payload });
  expect(answer.error).toBeUndefined();
  return answer.value as Record<string, unknown>;
};
const send = async (view: Awaited<ReturnType<typeof open>>, text: string) =>
  (await run("send", { text, revision: view.draft().state.revision })).outcome;

const errorOf = (view: Awaited<ReturnType<typeof open>>) =>
  view.chat().notices.find(({ kind }) => kind === "error")?.text;

const bubbles = () =>
  optimisticUserMessagesStore.getState().byThreadKey[chat.key]?.map(({ message }) => message.text);

describe("sending", () => {
  it("shows the message at once and starts a turn", async () => {
    const view = await open();
    expect(view.chat()).toMatchObject({
      phase: "ready",
      notices: [],
      delivery: "now",
      buttons: {
        empty: { kind: "send", enabled: false },
        message: { kind: "send", enabled: true },
        goal: { kind: "send", enabled: true },
      },
    });
    let answer = () => {};
    chat.dispatchCommand.mockImplementationOnce(
      () => new Promise((resolve) => (answer = () => resolve({ sequence: 2 }))),
    );

    expect(await send(view, "Fix the build")).toBe("sent");
    expect(bubbles()).toEqual(["Fix the build"]);
    await eventually(() => expect(view.draft().state).toMatchObject({ text: "", revision: 1 }));
    answer();
    await eventually(() => expect(chat.commands("thread.turn.start")).toHaveLength(1));
    const [turn] = chat.commands("thread.turn.start");
    expect(turn).toMatchObject({
      message: { text: "Fix the build" },
      modelSelection: { model: "gpt-a" },
      runtimeMode: "approval-required",
    });

    // The machine's own copy takes the bubble's place.
    chat.update({
      messages: [
        {
          id: turn!.message.messageId,
          role: "user",
          text: "Fix the build",
          turnId: null,
          streaming: false,
          createdAt: turn!.createdAt,
          updatedAt: turn!.createdAt,
        },
      ],
    });
    await eventually(() => expect(bubbles() ?? []).toEqual([]));
  });

  it("sends a second tap of the same text once", async () => {
    const view = await open();
    const { revision } = view.draft().state;
    const outcomes = await Promise.all([
      run("send", { text: "Once", revision }),
      run("send", { text: "Once", revision }),
    ]);
    expect(outcomes.map(({ outcome }) => outcome)).toEqual(["sent", "kept"]);
    await eventually(() => expect(chat.commands("thread.turn.start")).toHaveLength(1));
    expect(view.draft().state.text).toBe("");
  });

  it("puts the text back in front of newer typing when the machine refuses the turn", async () => {
    const view = await open();
    chat.dispatchCommand.mockImplementation(async (command) => {
      if (command.type === "thread.turn.start") throw new Error("The provider is not signed in.");
      return { sequence: 1 };
    });
    expect(await send(view, "Fix it")).toBe("sent");
    await eventually(() => expect(errorOf(view)).toBe("The provider is not signed in."));
    expect(view.draft().state.text).toBe("Fix it");
    expect(bubbles() ?? []).toEqual([]);
    await run("dismissError");
    await eventually(() => expect(errorOf(view)).toBeUndefined());
  });

  it("neither loses nor repeats a turn whose answer the connection swallowed", async () => {
    const view = await open();
    chat.dispatchCommand.mockImplementation(async (command) => {
      if (command.type !== "thread.turn.start") return { sequence: 1 };
      chat.disconnect();
      throw new Error("SocketCloseError: 1006");
    });
    await send(view, "Deploy");
    await eventually(() =>
      expect(view.queue().lists.rows).toMatchObject([{ text: "Deploy", onThisPhone: true }]),
    );
    expect(view.draft().state.text).toBe("");
    const [first] = chat.commands("thread.turn.start");

    // The turn had arrived after all: the chat comes back with the message in it.
    chat.dispatchCommand.mockImplementation(async () => ({ sequence: 1 }));
    chat.update({
      messages: [
        {
          id: first!.message.messageId,
          role: "user",
          text: "Deploy",
          turnId: null,
          streaming: false,
          createdAt: first!.createdAt,
          updatedAt: first!.createdAt,
        },
      ],
    });
    chat.reconnect();
    await eventually(() => expect(view.queue().lists.rows).toEqual([]));
    expect(chat.commands("thread.turn.start")).toHaveLength(1);
  });

  it.each(["The provider is not signed in.", "SocketCloseError: 1006"])(
    "stores nothing of a turn that fails with %j once its machine was removed",
    async (error) => {
      const view = await open();
      let fail = () => {};
      chat.dispatchCommand.mockImplementation((command) =>
        command.type === "thread.turn.start"
          ? new Promise((_resolve, reject) => (fail = () => reject(new Error(error))))
          : Promise.resolve({ sequence: 1 }),
      );
      await send(view, "Cut off");
      await eventually(() => expect(chat.commands("thread.turn.start")).toHaveLength(1));
      const { environmentId } = chat.params;
      expect((await host.run("connection.remove", { environmentId })).error).toBeUndefined();
      fail();
      // Written after the failure, so whatever the failure put back is stored by then as well.
      const elsewhere = createFakeChat();
      const typed = { ...elsewhere.params, text: "Typed later", revision: 0 };
      expect((await host.run("composer.setDraft", typed)).error).toBeUndefined();
      const stored = () => [...host.storage.values()].join("\n");
      await eventually(() => expect(stored()).toContain("Typed later"));
      expect(stored()).not.toContain("Cut off");
      elsewhere.dispose();
    },
  );

  it("keeps a message while the machine is away and sends it from the service, not a screen", async () => {
    const view = await open();
    chat.disconnect();
    await eventually(() => expect(view.chat().delivery).toBe("later"));
    expect(view.chat().notices).toMatchObject([{ kind: "note" }]);
    expect(await send(view, "Later")).toBe("saved");
    await eventually(() =>
      expect(JSON.parse(host.storage.get("ryco.threadOutbox.v1") ?? "[]")).toHaveLength(1),
    );
    const { storage } = host;
    host.dispose();

    // The app was closed meanwhile. Nothing is subscribed in the next run.
    host = startFakeHost({ storage });
    chat.reconnect();
    await eventually(() => expect(chat.commands("thread.turn.start")).toHaveLength(1));
    expect(chat.commands("thread.turn.start")[0]).toMatchObject({ message: { text: "Later" } });
  });

  it("waits for a current snapshot while saved rows are shown", async () => {
    const view = await open();
    chat.demote();
    await eventually(() => expect(view.chat().delivery).toBe("later"));
    expect(view.chat().notices[0]?.text).toContain("Catching up");
    expect(await send(view, "Soon")).toBe("saved");
    expect(chat.commands("thread.turn.start")).toHaveLength(0);
    chat.reconnect();
    await eventually(() => expect(chat.commands("thread.turn.start")).toHaveLength(1));
  });

  it("queues on the machine behind a running turn", async () => {
    chat.allow(["serverFollowUpQueue"]);
    chat.startTurn();
    const view = await open();
    expect(view.chat()).toMatchObject({
      buttons: { empty: { kind: "stop", enabled: true }, message: { kind: "queue" } },
      delivery: "queue",
    });
    expect(await send(view, "Then test")).toBe("queued");
    expect(chat.commands("thread.queue.add")).toHaveLength(1);
    expect(chat.commands("thread.turn.start")).toHaveLength(0);
  });

  it("queues on this phone for a machine without a queue, and sends when the turn ends", async () => {
    chat.startTurn();
    const view = await open();
    expect(await send(view, "Then test")).toBe("queued");
    await eventually(() =>
      expect(view.queue().lists.rows).toMatchObject([
        { text: "Then test", onThisPhone: true, steerUnavailable: null },
      ]),
    );
    expect(chat.commands("thread.turn.start")).toHaveLength(0);
    chat.endTurn();
    await eventually(() => expect(chat.commands("thread.turn.start")).toHaveLength(1));
  });

  it("steers a queued message into the running turn", async () => {
    chat.startTurn();
    const view = await open();
    await send(view, "Use pnpm");
    await eventually(() => expect(view.queue().lists.rows).toHaveLength(1));
    const [row] = view.queue().lists.rows;
    expect(await run("changeQueued", { messageId: row!.id, action: "steer" })).toEqual({
      done: true,
    });
    const [steer] = chat.commands("thread.turn.steer");
    expect(steer).toMatchObject({ expectedTurnId: "turn-1" });
    chat.endTurn();
    // Once the machine shows the message, it leaves the queue without a turn of its own.
    chat.update({
      messages: [
        {
          id: row!.id,
          role: "user",
          text: "Use pnpm",
          turnId: "turn-1",
          streaming: false,
          createdAt: "2026-08-19T10:01:00.000Z",
          updatedAt: "2026-08-19T10:01:00.000Z",
        },
      ],
    });
    await eventually(() => expect(view.queue().lists.rows).toEqual([]));
    expect(chat.commands("thread.turn.start")).toHaveLength(0);
  });

  it("keeps the text and says why when a send is refused", async () => {
    const view = await open();
    expect(await send(view, "/btw what is this?")).toBe("kept");
    await eventually(() => expect(errorOf(view)).toContain("side question"));
    expect(view.draft().state.text).toBe("/btw what is this?");
    expect(await send(view, "   ")).toBe("kept");
    expect(chat.dispatchCommand).not.toHaveBeenCalled();
  });

  it("sets a goal instead of starting a turn with its text", async () => {
    const view = await open();
    expect(await send(view, "/goal Ship it")).toBe("goal-changed");
    expect(chat.commands("thread.turn.start")).toHaveLength(0);
    expect(chat.dispatchCommand).toHaveBeenCalled();
    await eventually(() => expect(view.draft().state.text).toBe(""));
  });
});

describe("beside the conversation", () => {
  const conversation = () => {
    const id = host.subscribe("thread.timeline", chat.params);
    return () => host.value<ThreadTopics["timeline"]>(id);
  };

  it("shows a message at once, and once when the machine echoes it", async () => {
    let answer = (_: { sequence: number }) => {};
    chat.dispatchCommand.mockImplementation(async ({ type }) =>
      type === "thread.turn.start" ? new Promise((resolve) => (answer = resolve)) : { sequence: 1 },
    );
    const view = await open();
    const timeline = conversation();
    await send(view, "Hello");
    await eventually(() =>
      expect(timeline().lists.rows).toMatchObject([
        { kind: "user", text: "Hello", message: { sending: true } },
      ]),
    );
    await eventually(() => expect(chat.commands("thread.turn.start")).toHaveLength(1));
    const { messageId } = chat.commands("thread.turn.start")[0]!.message;
    answer({ sequence: 2 });
    chat.update({
      messages: [
        {
          id: messageId,
          role: "user",
          text: "Hello",
          turnId: null,
          streaming: false,
          createdAt: "2026-08-19T10:00:01.000Z",
          updatedAt: "2026-08-19T10:00:01.000Z",
        },
      ],
    });
    await eventually(() =>
      expect(timeline().lists.rows).toMatchObject([
        { kind: "user", text: "Hello", message: { sending: false } },
      ]),
    );
  });

  it("takes back a message the chat was rewound to, files included, below what is typed", () => {
    // Without a bridge: the revert itself is the conversation's, and tested there.
    const added: DraftComposerAttachment[] = [];
    let text = "Typed";
    let attachments: ReadonlyArray<DraftComposerAttachment> = [];
    const services: Parameters<typeof holdReturnedMessage>[0] = {
      drafts: {
        replaceText: (_key, replace) => {
          text = replace(text);
        },
        setAttachments: (_key, update) => {
          attachments = update(attachments);
        },
      },
      uploads: {
        add: (_ref, attachment) => {
          added.push(attachment);
        },
      },
    };
    const file = {
      type: "file" as const,
      id: "f",
      name: "log.txt",
      mimeType: "text/plain",
      sizeBytes: 1,
      readUri: "picked/log.txt",
    };
    holdReturnedMessage(services, chat.key, { prompt: "Go on", attachments: [file] });
    expect(text).toBe("Typed\n\nGo on");
    expect(attachments).toEqual([file]);
    expect(added).toEqual([file]);
  });
});

describe("stopping", () => {
  it("interrupts the turn, says so until it ended, and holds this phone's queue", async () => {
    chat.startTurn();
    const view = await open();
    await send(view, "After that");
    expect(await run("stop")).toEqual({ done: true });
    expect(chat.commands("thread.turn.interrupt")).toHaveLength(1);
    await eventually(() =>
      expect(view.chat().buttons.empty).toEqual({ kind: "stop", enabled: false }),
    );
    chat.endTurn();
    await eventually(() =>
      expect(view.chat()).toMatchObject({ running: false, buttons: { empty: { kind: "send" } } }),
    );
    await eventually(() => expect(view.queue().state.canResume).toBe(true));
    expect(chat.commands("thread.turn.start")).toHaveLength(0);
    await run("pauseQueue", { paused: false });
    await eventually(() => expect(chat.commands("thread.turn.start")).toHaveLength(1));
  });

  it("gives the button back when the interrupt never arrived", async () => {
    chat.startTurn();
    const view = await open();
    chat.dispatchCommand.mockRejectedValueOnce(new Error("Timed out."));
    expect(await run("stop")).toEqual({ done: false });
    await eventually(() =>
      expect(view.chat()).toMatchObject({
        buttons: { empty: { kind: "stop", enabled: true } },
        notices: [{ kind: "error", text: "Could not stop. Timed out." }],
      }),
    );
  });
});

describe("the queue", () => {
  const entry = (id: string, text: string) => ({
    messageId: id,
    text,
    attachments: [],
    modelSelection: { instanceId: "codex-1", model: "gpt-a" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    tokenMode: "balanced",
    createdAt: "2026-08-19T10:00:00.000Z",
    updatedAt: "2026-08-19T10:00:00.000Z",
    revision: 1,
    status: "queued",
    author: "user",
  });
  const queued = async () => {
    chat.allow(["serverFollowUpQueue"]);
    chat.startTurn();
    chat.update({
      followUpQueue: { entries: [entry("m1", "One"), entry("m2", "Two")], hold: null },
    });
    const view = await open();
    await eventually(() => expect(view.queue().lists.rows).toHaveLength(2));
    return view;
  };

  it("edits a message on the machine in the text field", async () => {
    const view = await queued();
    expect(view.queue().lists.rows).toMatchObject([
      { id: "m1", canMoveUp: false, canMoveDown: true, canRemove: true, onThisPhone: false },
      { id: "m2", canMoveUp: true, canMoveDown: false },
    ]);
    expect(await run("changeQueued", { messageId: "m2", action: "edit" })).toEqual({ done: true });
    await eventually(() => expect(view.chat().editingQueued).toBe(true));
    expect(view.draft().state).toMatchObject({ text: "Two", revision: 1 });
    expect(await send(view, "Two, but better")).toBe("edited");
    expect(chat.commands("thread.queue.edit")).toMatchObject([
      { messageId: "m2", text: "Two, but better" },
    ]);
    await eventually(() => expect(view.chat().editingQueued).toBe(false));
    expect(view.draft().state.text).toBe("");
  });

  it("does not turn an edit into a second message when the app is closed during it", async () => {
    await queued();
    await run("changeQueued", { messageId: "m1", action: "edit" });
    await run("setDraft", { text: "One more", revision: 1 });
    host.post({ type: "signal", name: "app-phase", payload: { phase: "background" } });
    const { storage } = host;
    host.dispose();
    host = startFakeHost({ storage });
    const view = await open();
    expect(view.draft().state.text).toBe("");
    expect(view.queue().lists.rows).toHaveLength(2);
  });

  it("edits and removes a message kept on this phone", async () => {
    chat.startTurn();
    const view = await open();
    await send(view, "Mine");
    await eventually(() => expect(view.queue().lists.rows).toHaveLength(1));
    await run("changeQueued", { messageId: view.queue().lists.rows[0]!.id, action: "edit" });
    await eventually(() => expect(view.queue().lists.rows).toEqual([]));
    expect(view.draft().state.text).toBe("Mine");
    expect(view.chat().editingQueued).toBe(false);
    await send(view, "Mine again");
    await eventually(() => expect(view.queue().lists.rows).toHaveLength(1));
    await run("changeQueued", { messageId: view.queue().lists.rows[0]!.id, action: "remove" });
    await eventually(() => expect(view.queue().lists.rows).toEqual([]));
    expect(chat.dispatchCommand).not.toHaveBeenCalled();
  });

  it("leaves the message alone when the edit is cancelled, and says when it was sent meanwhile", async () => {
    const view = await queued();
    await run("changeQueued", { messageId: "m1", action: "edit" });
    await run("cancelEdit");
    await eventually(() => expect(view.chat().editingQueued).toBe(false));
    expect(view.draft().state.text).toBe("");
    expect(chat.dispatchCommand).not.toHaveBeenCalled();

    await run("changeQueued", { messageId: "m1", action: "edit" });
    chat.update({ followUpQueue: { entries: [entry("m2", "Two")], hold: null } });
    await eventually(() => expect(view.chat().editingQueued).toBe(false));
    await eventually(() => expect(view.chat().notices).toMatchObject([{ kind: "error" }]));
    // What was written stays in the field.
    expect(view.draft().state.text).toBe("One");
  });

  it("does not put a file picked for a cancelled edit into the next draft", async () => {
    const view = await queued();
    await run("changeQueued", { messageId: "m1", action: "edit" });
    const files = [{ kind: "image", name: "a.jpg" }];
    const [id] = (await run("beginAttachments", { files })).ids as ReadonlyArray<string>;
    await run("cancelEdit");
    const file = { reference: "picked/a.jpg", name: "a.jpg", mimeType: "image/jpeg", sizeBytes: 9 };
    const outcome = { kind: "copied", file };
    expect(await run("finishAttachment", { id, outcome })).toEqual({ done: false });
    await eventually(() => expect(view.chat().editingQueued).toBe(false));
    expect(view.draft().lists.attachments).toEqual([]);
  });

  it("removes, moves and pauses on the machine", async () => {
    await queued();
    await run("changeQueued", { messageId: "m1", action: "remove" });
    await run("changeQueued", { messageId: "m2", action: "move-up" });
    await run("pauseQueue", { paused: true });
    expect(chat.dispatchCommand.mock.calls.map(([command]) => command.type)).toEqual([
      "thread.queue.remove",
      "thread.queue.move",
      "thread.queue.hold",
    ]);
  });
});

describe("model and access", () => {
  const models = async (query = "") => {
    const id = host.subscribe("composer.models", {
      ...chat.params,
      tab: "codex-1",
      query,
      expandedLegacy: [],
      place: "chat",
    });
    return () => host.value<Topics["models"]>(id);
  };

  it("sends the next message on the picked model", async () => {
    const view = await open();
    const list = await models();
    await eventually(() => expect(list().lists.rows).toHaveLength(2));
    // The dial leads from another tab to the one of the model in use.
    expect(view.chat().model?.tab).toBe("codex-1");
    expect(list().state.tabs.map(({ id }) => id)).toEqual(["favorites", "codex-1", "claude-1"]);
    const other = list().lists.rows.find((row) => !row.active);
    expect(await run("pickModel", { place: "chat", rowId: other!.id })).toEqual({ done: true });
    await eventually(() => expect(view.chat().model?.label).toBe("GPT-B"));
    await send(view, "Go");
    await eventually(() =>
      expect(chat.commands("thread.turn.start")).toMatchObject([
        { modelSelection: { instanceId: "codex-1", model: "gpt-b" } },
      ]),
    );
  });

  it("stores a pick on a machine that shares it, and takes over one made elsewhere", async () => {
    chat.allow(["liveThreadModelSelection"]);
    const view = await open();
    expect(await run("setTuning", { place: "chat", change: "scale", value: "high" })).toEqual({
      done: true,
    });
    await eventually(() => expect(chat.commands("thread.meta.update")).toHaveLength(1));
    const stored = (value: string) => ({
      modelSelection: {
        instanceId: "codex-1",
        model: "gpt-a",
        options: [{ id: "reasoningEffort", value }],
      },
    });
    expect(chat.commands("thread.meta.update")[0]).toMatchObject(stored("high"));
    chat.update(stored("high"));
    chat.update(stored("low"));
    await eventually(() => expect(view.chat().model?.dial?.scale?.index).toBe(0));
  });

  it("stars a model and finds it by search", async () => {
    await open();
    const list = await models("gpt-b");
    await eventually(() => expect(list().lists.rows).toHaveLength(1));
    expect(list().state.openTab).toBeNull();
    await run("toggleFavoriteModel", { place: "chat", rowId: list().lists.rows[0]!.id });
    await eventually(() => expect(list().lists.rows[0]!.favorite).toBe(true));
  });

  it("keeps a starred model and the chat list's filter side by side for the next launch", async () => {
    await open();
    const stars = async () => {
      const list = await models("gpt-b");
      await eventually(() => expect(list().lists.rows).toHaveLength(1));
      return list;
    };
    const before = await stars();
    // One right after the other: each writes the whole record.
    await Promise.all([
      run("toggleFavoriteModel", { place: "chat", rowId: before().lists.rows[0]!.id }),
      host.run("chats.selectFilter", { filter: "done" }),
    ]);
    const { storage } = host;
    await eventually(() =>
      // The key the Expo app reads and writes too.
      expect(JSON.parse(storage.get("ryco.preferences") ?? "{}")).toMatchObject({
        favorites: [{ provider: "codex-1", model: "gpt-b" }],
        chatsFilter: "done",
      }),
    );

    host.dispose();
    host = startFakeHost({ storage });
    await open();
    const after = await stars();
    const chats = host.subscribe("chats.list", {});
    await eventually(() => {
      expect(after().lists.rows[0]!.favorite).toBe(true);
      expect(host.value<(typeof chatsContract)["topics"]["list"]>(chats).state.filter).toBe("done");
    });
  });

  it("turns the effort dial and back", async () => {
    const view = await open();
    expect(view.chat().model?.dial?.scale).toMatchObject({ kind: "effort", index: 1 });
    expect(await run("setTuning", { place: "chat", change: "scale", value: "high" })).toEqual({
      done: true,
    });
    await eventually(() => expect(view.chat().model?.dial?.scale?.index).toBe(2));
    expect(await run("setTuning", { place: "chat", change: "scale", value: "nonsense" })).toEqual({
      done: false,
    });
    await run("setTuning", { place: "chat", change: "reset", value: "" });
    await eventually(() => expect(view.chat().model?.dial?.isDefault).toBe(true));
  });

  it("changes access on the machine and shows the caution once it is stored", async () => {
    const view = await open();
    expect(view.chat().access).toMatchObject({ caution: false });
    expect(await run("setPolicy", { policy: "access", value: "full-access" })).toEqual({
      done: true,
    });
    expect(chat.commands("thread.runtime-mode.set")).toMatchObject([
      { runtimeMode: "full-access" },
    ]);
    chat.update({ runtimeMode: "full-access" });
    await eventually(() => expect(view.chat().access?.caution).toBe(true));
  });

  it("offers token modes only while the machine's token saving is on", async () => {
    const view = await open();
    expect(view.chat().access?.tokens).toEqual([]);
    expect(await run("setPolicy", { policy: "tokens", value: "balanced" })).toEqual({
      done: false,
    });
    chat.setTokenSaving(true);
    await eventually(() =>
      expect(view.chat().access?.tokens.map(({ id }) => id)).toEqual([
        "off",
        "balanced",
        "aggressive",
      ]),
    );
    expect(await run("setPolicy", { policy: "tokens", value: "balanced" })).toEqual({ done: true });
    expect(chat.commands("thread.token-mode.set")).toMatchObject([{ tokenMode: "balanced" }]);
  });

  it("holds both while the machine is away", async () => {
    chat.setTokenSaving(true);
    const view = await open();
    chat.disconnect();
    await eventually(() => expect(view.chat().controlsEnabled).toBe(false));
    expect(await run("setPolicy", { policy: "tokens", value: "off" })).toEqual({ done: false });
  });
});

describe("the context ring", () => {
  const details = () =>
    host.value<Topics["context"]>(host.subscribe("composer.context", chat.params)).state;

  const UNKNOWN = { percent: null, accessibilityLabel: "Context window use not known yet" };
  const gauge = (payload: Record<string, unknown>, turnId = "turn-1") => ({
    id: "gauge",
    kind: "context-window.updated",
    tone: "info",
    summary: "Context window updated",
    turnId,
    createdAt: "2026-08-19T10:00:05.000Z",
    payload,
  });
  const claude = (options?: ReadonlyArray<{ id: string; value: string }>) => ({
    modelSelection: { instanceId: "claude-1", model: "opus", ...(options ? { options } : {}) },
  });

  it("shows what the provider reported, also while the next turn runs", async () => {
    chat.update({ activities: [gauge({ usedTokens: 70_000, maxTokens: 200_000 })] });
    const view = await open();
    const known = { percent: 35, accessibilityLabel: "Context window 35% used" };
    expect(view.chat().contextUse).toEqual(known);
    chat.startTurn();
    await eventually(() => expect(view.chat().running).toBe(true));
    expect(view.chat().contextUse).toEqual(known);
  });

  it("does not know it before the provider said anything", async () => {
    chat.startTurn();
    const view = await open();
    expect(view.chat()).toMatchObject({ running: true, contextUse: UNKNOWN });
    // A request always takes some: 0 is a provider that has not counted yet.
    chat.update({ activities: [gauge({ usedTokens: 0, maxTokens: 200_000 })] });
    await eventually(() => expect(view.chat().contextUse).toEqual(UNKNOWN));
  });

  it("says what fills it when the parts add up, and else what the last request was", () => {
    const report = {
      usedTokens: 50_000,
      maxTokens: 200_000,
      totalProcessedTokens: 90_000,
      inputTokens: 48_000,
      cachedInputTokens: 38_000,
      outputTokens: 2_000,
      reasoningOutputTokens: 500,
      compactsAutomatically: true,
    };
    chat.update({ activities: [gauge(report)] });
    expect(details()).toMatchObject({
      label: "25% used",
      detail: "50k of 200k tokens",
      fraction: 0.25,
      parts: {
        title: "What fills it",
        items: [
          { id: "cached", tokens: "38k", share: 0.76 },
          { id: "input", label: "New input", tokens: "10k", share: 0.2 },
          { id: "output", tokens: "2k", share: 0.04 },
        ],
      },
      notes: [
        "The agent makes room by itself when it gets full.",
        "90k tokens processed in all of this chat.",
      ],
      cache: null,
    });
    // An agent that counts what it thought beside its output.
    chat.update({ activities: [gauge({ ...report, usedTokens: 50_500 })] });
    expect(details().parts).toMatchObject({
      fills: true,
      items: [{}, {}, {}, { id: "reasoning", tokens: "500" }],
    });
    chat.update({ activities: [gauge({ ...report, usedTokens: 12_000 })] });
    expect(details().parts).toMatchObject({ title: "Last reported", fills: false });
    chat.update({ activities: [] });
    expect(details()).toMatchObject({
      label: "Context window use not known yet",
      fraction: null,
      parts: null,
    });
  });

  it("has the model picker tell Claude's prompt cache, and only what was observed", async () => {
    const note = () =>
      host.value<Topics["models"]>(
        host.subscribe("composer.models", {
          ...chat.params,
          place: "chat",
          tab: null,
          query: "",
          expandedLegacy: [],
        }),
      ).state.cache;
    const session = (providerName: string) => ({
      status: "ready",
      providerName,
      runtimeMode: "full-access",
      activeTurnId: null,
      lastError: null,
      updatedAt: "2026-08-19T10:00:00.000Z",
    });
    chat.update({ ...claude(), session: session("claudeAgent"), activities: [] });
    await eventually(() => expect(note()).toBeNull());
    const claudeCache = {
      source: "assistant-usage",
      observedAt: "2026-08-19T10:00:05.000Z",
      runtimeSessionId: "runtime-1",
      providerInstanceId: "claude-1",
      model: "opus",
      messageId: "request-1",
      directInputTokens: 100,
      cacheReadInputTokens: 38_000,
      cacheWriteInputTokens: 4_000,
    };
    chat.update({ activities: [gauge({ usedTokens: 50_000, claudeCache })] });
    await eventually(() =>
      expect(note()).toEqual({ title: "Prompt cache", summary: "38k read · 4k written" }),
    );
    chat.update({ session: session("codex") });
    await eventually(() => expect(note()).toBeNull());
  });

  it("offers to make room where the agent can on request, or says what it waits for", async () => {
    chat.update({ activities: [gauge({ usedTokens: 50_000, compactsOnRequest: true })] });
    chat.startTurn();
    await eventually(() =>
      expect(details().compact).toMatchObject({
        enabled: false,
        detail: "Wait until the current turn finishes and the session is ready.",
      }),
    );
    chat.update({
      latestTurn: null,
      session: {
        threadId: chat.params.threadId,
        status: "ready",
        providerName: "codex",
        providerInstanceId: "codex-1",
        runtimeSessionId: "runtime-1",
        runtimeMode: "approval-required",
        activeTurnId: null,
        lastError: null,
        updatedAt: "2026-08-19T10:00:09.000Z",
      },
    });
    await eventually(() => expect(details().compact).toMatchObject({ enabled: true }));
    chat.disconnect();
    await eventually(() =>
      expect(details().compact).toMatchObject({
        enabled: false,
        detail: "Reconnect to compact this chat.",
      }),
    );
    // One that compacts only by itself.
    chat.update({ activities: [gauge({ usedTokens: 50_000, compactsAutomatically: true })] });
    expect(details().compact).toBeNull();
  });

  it("does not know it of a chat that is not loaded", async () => {
    const id = host.subscribe("composer.chat", { ...chat.params, threadId: "not-loaded" });
    expect(host.value<Topics["chat"]>(id).state).toMatchObject({
      phase: expect.not.stringContaining("ready"),
      contextUse: UNKNOWN,
    });
  });

  it("measures Claude's first turn, which names no limit, against the window on the model pill", async () => {
    chat.update({ ...claude(), activities: [gauge({ usedTokens: 350_000 })] });
    chat.startTurn();
    const view = await open();
    expect(view.chat()).toMatchObject({
      running: true,
      model: { contextWindow: "1M" },
      contextUse: { percent: 35 },
    });
    chat.update(claude([{ id: "contextWindow", value: "200k" }]));
    chat.update({ activities: [gauge({ usedTokens: 50_000 })] });
    await eventually(() =>
      expect(view.chat()).toMatchObject({
        model: { contextWindow: "200K" },
        contextUse: { percent: 25 },
      }),
    );
  });

  it("keeps measuring when a running turn's report replaces one that named the limit", async () => {
    // Claude has one gauge for the chat; a session that was started again forgot the limit.
    chat.update({
      ...claude(),
      activities: [gauge({ usedTokens: 350_000, maxTokens: 1_000_000 }, "turn-0")],
    });
    const view = await open();
    expect(view.chat().contextUse.percent).toBe(35);
    chat.startTurn();
    chat.update({ activities: [gauge({ usedTokens: 420_000 })] });
    await eventually(() =>
      expect(view.chat()).toMatchObject({ running: true, contextUse: { percent: 42 } }),
    );
  });

  it("names the tokens when nobody knows how many fit", async () => {
    chat.update({ activities: [gauge({ usedTokens: 12_300 })] });
    const view = await open();
    expect(view.chat().contextUse).toEqual({
      percent: null,
      accessibilityLabel: "Context window 12k tokens used",
    });
  });
});

describe("suggestions", () => {
  const type = (text: string, cursor: number | null = text.length) =>
    run("suggest", { text, cursor });

  it("lists commands and skills for a slash and carries out a mode command", async () => {
    const view = await open();
    await type("/");
    await eventually(() => expect(view.suggestions().state.open).toBe(true));
    expect(view.suggestions().lists.items.map(({ label }) => label)).toEqual([
      "/model",
      "/plan",
      "/default",
      "/goal",
      "/btw",
      "/review",
      "skill:pdf",
    ]);
    expect(await run("acceptSuggestion", { id: "cmd:model", text: "/", cursor: 1 })).toEqual({
      text: "",
      cursor: 0,
      opensModelPicker: true,
      opensSideChat: false,
    });
    await type("/pl");
    await run("acceptSuggestion", { id: "cmd:plan", text: "/pl", cursor: 3 });
    await eventually(() =>
      expect(chat.commands("thread.interaction-mode.set")).toMatchObject([
        { interactionMode: "plan" },
      ]),
    );
    await eventually(() => expect(view.suggestions().state.open).toBe(false));
  });

  it("lists the top of the project for a bare at-sign and searches for a name", async () => {
    const view = await open();
    await type("See @");
    await eventually(() =>
      expect(view.suggestions().lists.items).toMatchObject([
        { label: "src", kind: "folder" },
        { label: "README.md", kind: "file" },
      ]),
    );
    await type("See @a");
    await type("See @ap");
    const file = await eventually(() => {
      const { state, lists } = view.suggestions();
      expect(state.loading).toBe(false);
      expect(lists.items).toMatchObject([{ label: "app.ts" }]);
      return lists.items[0];
    });
    // Only the last of two quick keystrokes is searched for.
    expect(chat.searchEntries.mock.calls.map(([{ query }]) => query)).toEqual(["ap"]);
    expect(
      await run("acceptSuggestion", { id: file!.id, text: "See @ap", cursor: 7 }),
    ).toMatchObject({ text: "See @src/app.ts ", cursor: 16 });
  });

  it("names no temporary chat while the screen is shared", async () => {
    const rule = { afterMinutes: 60, onClose: false, onSettle: false };
    chat.listWith([
      { id: "plain", title: "Fix the login" },
      { id: "brief", title: "Fix a secret", temporary: { rule, since: new Date().toISOString() } },
    ]);
    const view = await open();
    const labels = () => view.suggestions().lists.items.map(({ label }) => label);
    await type("See @Fix");
    await eventually(() =>
      expect(labels()).toEqual(expect.arrayContaining(["Fix the login", "Fix a secret"])),
    );
    const chip = async () =>
      ((await type("See @thread:brief ")).chips as ReadonlyArray<{ label: string }>)[0]?.label;
    expect(await chip()).toBe("Fix a secret");
    await type("See @Fix");
    expect(view.suggestions().state.hidesNames).toBe(false);
    await host.run("settings.reportDevice", { languages: ["en"], isScreenCaptured: true });
    await eventually(() => {
      expect(labels()).toContain("Fix the login");
      expect(labels()).not.toContain("Fix a secret");
    });
    expect(view.suggestions().state.hidesNames).toBe(true);
    expect(await chip()).not.toContain("secret");
  });

  it("names the chips in the text and keeps the last one while the text ends with it", async () => {
    await open();
    expect(await type("Use $pdf on @src/app.ts ")).toEqual({
      chips: [
        { kind: "skill", start: 4, end: 8, label: "pdf" },
        { kind: "file", start: 12, end: 23, label: "app.ts" },
      ],
      goal: false,
    });
    expect(await type("Use $pdf on @src/app.ts")).toMatchObject({
      chips: [{ label: "pdf" }, { label: "app.ts" }],
    });
    expect(await type("Use $pdf on @src/app.t")).toMatchObject({ chips: [{ label: "pdf" }] });
  });

  it("says when the text is a goal instead of a message", async () => {
    await open();
    expect(await type("/goal Ship it")).toMatchObject({ goal: true });
  });

  it("closes without a caret and refuses a row that no longer applies", async () => {
    const view = await open();
    await type("/");
    await type("/", null);
    await eventually(() => expect(view.suggestions().state.open).toBe(false));
    const late = await host.run("composer.acceptSuggestion", {
      ...chat.params,
      id: "cmd:model",
      text: "hello",
      cursor: 5,
    });
    expect(late.error?.code).toBe("out-of-date");
  });
});

describe("approvals and limits", () => {
  it("lets a message decline the approval on screen and join the turn", async () => {
    chat.startTurn();
    chat.update({
      session: { ...chat.session("running", "turn-1"), runtimeSessionId: "runtime-1" },
      activities: [
        {
          id: "activity-1",
          kind: "approval.requested",
          payload: {
            requestId: "request-1",
            requestKind: "command",
            approvalIdentity: { requestEventId: "activity-1", runtimeSessionId: "runtime-1" },
          },
          tone: "approval",
          turnId: "turn-1",
          summary: "Run rm",
          createdAt: "2026-08-19T10:00:00.000Z",
          sequence: 1,
        },
      ],
    });
    const view = await open();
    expect(view.chat()).toMatchObject({
      buttons: { message: { kind: "steer", enabled: true } },
      placeholder: "Send a message to decline and redirect",
    });
    // Too soon to have read it.
    expect(await send(view, "No, use trash")).toBe("kept");
    await eventually(() => expect(errorOf(view)).toBeDefined());
    expect(chat.dispatchCommand).not.toHaveBeenCalled();

    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
    // The provider takes the decline: the approval is gone before the message joins the turn.
    chat.dispatchCommand.mockImplementation(async (command) => {
      if (command.type === "thread.approval.respond") chat.update({ activities: [] });
      return { sequence: 1 };
    });
    expect(await send(view, "No, use trash")).toBe("steered");
    expect(chat.commands("thread.approval.respond")).toMatchObject([{ decision: "decline" }]);
    await eventually(() => expect(chat.commands("thread.turn.steer")).toHaveLength(1));
    clock.mockRestore();
  });

  it("offers what a usage limit leaves to do and still sends", async () => {
    chat.allow(["usageLimitRecovery"]);
    chat.update({
      usageLimit: {
        limitId: "usage-limit:thread-1:turn-1",
        provider: "codex",
        providerInstanceId: "codex-1",
        turnId: "turn-1",
        message: "Limit reached",
        limitedAt: "2026-08-19T10:00:00.000Z",
        resetAt: new Date(Date.now() + 3_600_000).toISOString(),
        autoResume: null,
        updatedAt: "2026-08-19T10:00:00.000Z",
      },
    });
    const view = await open();
    expect(view.chat().buttons.message.enabled).toBe(true);
    expect(view.chat().usageLimit?.actions.map(({ id }) => id)).toContain("configure");
    chat.dispatchCommand.mockRejectedValueOnce(new Error("Not now."));
    expect(await run("usageLimitAction", { action: "configure" })).toEqual({ done: false });
    await eventually(() => expect(view.chat().usageLimit?.error).toBe("Not now."));
    expect(await run("usageLimitAction", { action: "configure" })).toEqual({ done: true });
    expect(chat.commands("thread.usage-limit.configure").at(-1)).toMatchObject({
      autoResume: true,
    });
  });
});

describe("the draft", () => {
  it("answers typing with its own text once it replaced the field's", async () => {
    const view = await open();
    expect(await run("setDraft", { text: "Go on", revision: 0 })).toEqual({
      text: "Go on",
      revision: 0,
    });
    await send(view, "Go on");
    await eventually(() => expect(view.draft().state.revision).toBeGreaterThan(0));
    const { revision } = view.draft().state;
    expect(await run("setDraft", { text: "Go on", revision: 0 })).toEqual({ text: "", revision });
  });

  it("comes back after the app was closed", async () => {
    await open();
    await run("setDraft", { text: "Half a thou", revision: 0 });
    host.post({ type: "signal", name: "app-phase", payload: { phase: "background" } });
    await eventually(() => expect(host.storage.get("ryco.composer.drafts.v1")).toContain("Half"));
    const { storage } = host;
    host.dispose();
    host = startFakeHost({ storage });
    const view = await open();
    expect(view.draft().state.text).toBe("Half a thou");
    expect(view.draft().state.revision).toBeGreaterThan(0);
  });

  it("of a temporary chat stays off the phone's storage until the chat is kept", async () => {
    const rule = { afterMinutes: 60, onClose: false, onSettle: false };
    chat.update({ temporary: { rule, since: new Date().toISOString() } });
    const view = await open();
    const stored = () => JSON.stringify([...host.storage]);
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
    try {
      await run("setDraft", { text: "Half a secret", revision: 0 });
      host.post({ type: "signal", name: "app-phase", payload: { phase: "background" } });
      // Longer than a draft waits to be written.
      await vi.advanceTimersByTimeAsync(1_000);
    } finally {
      vi.useRealTimers();
    }
    expect(stored()).not.toContain("secret");
    chat.update({ temporary: undefined });
    await eventually(() => expect(stored()).toContain("Half a secret"));
    expect(view.draft().state.text).toBe("Half a secret");
  });

  it("says that it is not saved while nobody knows yet whether the chat is temporary", async () => {
    // As after a launch without a connection: the machine has not said what it has.
    chat.dispose();
    const view = await open();
    const notices = () => view.chat().notices.filter(({ kind }) => kind === "storage");
    expect(view.chat().phase).toBe("loading");
    expect(notices()).toEqual([]);
    await run("setDraft", { text: "Half a thought", revision: 0 });
    await eventually(() =>
      expect(notices()).toEqual([
        { kind: "storage", text: expect.stringContaining("not saved on this iPhone yet") },
      ]),
    );
  });

  it("is kept, and the chat says so, while the phone's storage does not answer", async () => {
    const { storage } = host;
    host.dispose();
    storage.set("ryco.composer.drafts.v1", JSON.stringify({ [chat.key]: { text: "Stored" } }));
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
    try {
      host = startFakeHost({ storage });
      host.unreadable.add("ryco.composer.drafts.v1");
      host.unreadable.add("ryco.threadOutbox.v1");
      const view = await open();
      expect(view.chat().notices).toEqual([]);
      await run("setDraft", { text: "Typed", revision: 0 });
      await vi.advanceTimersByTimeAsync(6_000);
      await eventually(() =>
        expect(view.chat().notices).toEqual([
          { kind: "storage", text: expect.stringMatching(/^Your drafts and waiting messages/u) },
        ]),
      );
      expect(storage.get("ryco.composer.drafts.v1")).not.toContain("Typed");

      host.unreadable.clear();
      host.post({ type: "signal", name: "app-phase", payload: { phase: "background" } });
      host.post({ type: "signal", name: "app-phase", payload: { phase: "active" } });
      await eventually(() => expect(view.draft().state.text).toContain("Stored"));
      expect(view.draft().state.text).toContain("Typed");
      await eventually(() => expect(view.chat().notices).toEqual([]));
    } finally {
      vi.useRealTimers();
    }
  });

  it("comes back when the app was closed at a question the machine's refusal raised", async () => {
    chat.dispatchCommand.mockImplementation(async ({ type }) => {
      if (type !== "thread.turn.start") return { sequence: 1 };
      throw Object.assign(new Error("Background tasks are running."), {
        _tag: "OrchestrationDispatchCommandError",
        modelSwitchBlockedByBackgroundWork: { taskIds: ["task-1"] },
      });
    });
    const asked = await open();
    await send(asked, "Go on");
    await eventually(() => expect(asked.questions()).toHaveLength(1));
    host.post({ type: "signal", name: "app-phase", payload: { phase: "background" } });
    await eventually(() => expect(host.storage.get("ryco.composer.drafts.v1")).toContain("Go on"));
    // What a killed app leaves behind: nothing of its shutdown.
    const storage = new Map(host.storage);
    host.dispose();
    host = startFakeHost({ storage });
    const view = await open();
    expect(view.draft().state.text).toBe("Go on");
  });
});

describe("attachments", () => {
  const image = {
    reference: "picked/a.jpg",
    name: "a.jpg",
    mimeType: "image/jpeg",
    sizeBytes: 1000,
  };

  const begin = async (names: ReadonlyArray<string>) => {
    const files = names.map((name) => ({ kind: "image", name }));
    return (await run("beginAttachments", { files })).ids as ReadonlyArray<string>;
  };
  const copied = (file: Partial<typeof image> = {}) => ({
    kind: "copied",
    file: { ...image, ...file },
  });
  const attach = async (file: Partial<typeof image> = {}) => {
    const [id] = await begin([image.name]);
    return run("finishAttachment", { id, outcome: copied(file) });
  };

  it("holds a send until every picked file is copied", async () => {
    const view = await open();
    const [first, second] = await begin(["a.jpg", "b.jpg"]);
    await eventually(() =>
      expect(view.draft().lists.attachments).toMatchObject([
        { id: first, name: "a.jpg", status: "copying", reference: null },
        { id: second, name: "b.jpg", status: "copying" },
      ]),
    );
    expect(view.draft().state.freeSlots).toBe(18);
    expect(view.chat()).toMatchObject({
      buttons: { message: { enabled: false }, goal: { enabled: true } },
      notices: [{ kind: "note", text: "Adding 2 files…" }],
    });
    // A tap that was already on its way.
    expect(await send(view, "Look")).toBe("kept");
    expect(chat.commands("thread.turn.start")).toEqual([]);

    host.files.set(image.reference, { mimeType: "image/jpeg", base64: "AAAA" });
    expect(await run("finishAttachment", { id: first, outcome: copied() })).toEqual({ done: true });
    await eventually(() =>
      expect(view.chat().notices).toEqual([{ kind: "note", text: "Adding 'b.jpg'…" }]),
    );
    const outcome = { kind: "failed", problem: "'b.jpg' could not be read." };
    await run("finishAttachment", { id: second, outcome });
    await eventually(() =>
      expect(view.chat().notices).toEqual([{ kind: "error", text: outcome.problem }]),
    );
    expect(view.draft().lists.attachments).toMatchObject([{ id: first, status: "ready" }]);
    expect(await send(view, "Look")).toBe("sent");
    await eventually(() =>
      expect(chat.commands("thread.turn.start")).toMatchObject([
        { message: { text: "Look", attachments: [{ type: "image" }] } },
      ]),
    );
  });

  it("drops a file that was removed while it was copied", async () => {
    const view = await open();
    const [id] = await begin(["a.jpg"]);
    await run("removeAttachment", { id });
    expect(await run("finishAttachment", { id, outcome: copied() })).toEqual({ done: false });
    await eventually(() => expect(view.chat().buttons.message.enabled).toBe(true));
    expect(view.draft().lists.attachments).toEqual([]);
  });

  it("read an image's bytes only when its message goes out", async () => {
    const view = await open();
    host.files.set(image.reference, { mimeType: "image/jpeg", base64: "AAAA" });
    expect(await attach()).toEqual({ done: true });
    await eventually(() =>
      expect(view.draft().lists.attachments).toMatchObject([
        { kind: "image", reference: "picked/a.jpg", status: "ready", kept: false },
      ]),
    );
    expect(view.draft().state.freeSlots).toBe(19);
    expect(await send(view, "")).toBe("sent");
    await eventually(() => expect(chat.commands("thread.turn.start")).toHaveLength(1));
    expect(chat.commands("thread.turn.start")[0]!.message.attachments).toMatchObject([
      { type: "image", dataUrl: "data:image/jpeg;base64,AAAA" },
    ]);
    await eventually(() => expect(view.draft().lists.attachments).toEqual([]));
  });

  it("gives the message back when its image cannot be read any more", async () => {
    const view = await open();
    await attach();
    await send(view, "Look");
    await eventually(() => expect(view.chat().notices[0]?.text).toContain("The file is gone."));
    expect(view.draft().state.text).toBe("Look");
    expect(view.draft().lists.attachments).toHaveLength(1);
    expect(chat.commands("thread.turn.start")).toEqual([]);
  });

  it("stores no message whose machine was removed while its image was read", async () => {
    const view = await open();
    host.files.set(image.reference, { mimeType: "image/jpeg", base64: "AAAA" });
    await attach();
    chat.disconnect();
    await eventually(() => expect(view.chat().delivery).toBe("later"));
    let read = () => {};
    host.beforeRead.mockImplementationOnce(() => new Promise((resolve) => (read = resolve)));
    const sent = send(view, "Look");
    await eventually(() => expect(host.beforeRead).toHaveBeenCalled());
    const { environmentId } = chat.params;
    expect((await host.run("connection.remove", { environmentId })).error).toBeUndefined();
    read();
    await sent;
    const elsewhere = createFakeChat();
    const typed = { ...elsewhere.params, text: "Typed later", revision: 0 };
    await host.run("composer.setDraft", typed);
    const stored = () => [...host.storage.values()].join("\n");
    await eventually(() => expect(stored()).toContain("Typed later"));
    expect(stored()).not.toContain("Look");
    elsewhere.dispose();
  });

  it("removes one, and keeps the files drafts still name at the next launch", async () => {
    const view = await open();
    await attach();
    await attach({ reference: "picked/b.jpg" });
    await eventually(() => expect(view.draft().lists.attachments).toHaveLength(2));
    await run("removeAttachment", { id: view.draft().lists.attachments[0]!.id });
    await eventually(() => expect(view.draft().lists.attachments).toHaveLength(1));
    const { storage } = host;
    await eventually(() =>
      expect(storage.get("ryco.composer.drafts.v1")).toContain("picked/b.jpg"),
    );
    host.dispose();
    const file = { mimeType: "image/jpeg", base64: "AAAA" };
    host = startFakeHost({
      storage,
      files: new Map([
        ["picked/a.jpg", file],
        ["picked/b.jpg", file],
      ]),
    });
    await eventually(() => expect([...host.files.keys()]).toEqual(["picked/b.jpg"]));
  });
});
