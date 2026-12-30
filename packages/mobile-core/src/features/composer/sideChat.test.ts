import {
  ProviderInstanceId,
  type ServerProviderModel,
  type SideQuestionInput,
} from "@ryco/contracts";
import { ThreadId } from "@ryco/contracts/base-schemas";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { eventually } from "../../../test/support/eventually.ts";
import {
  ENVIRONMENT,
  HERE,
  THREAD,
  message,
  startThreadHost,
} from "../../../test/support/threadHost.ts";
import type { composerContract } from "./contract.ts";
import { composerFeature } from "./feature.ts";

type Topics = (typeof composerContract)["topics"];

let host: ReturnType<typeof startThreadHost>;
let topic: number;
let stop = () => {};
let answers: Array<{
  readonly input: SideQuestionInput;
  readonly answer: (text: string) => void;
  readonly fail: (reason: string) => void;
}>;

const model = (slug: string): ServerProviderModel => ({
  slug,
  name: slug.toUpperCase(),
  isCustom: false,
  capabilities: {
    optionDescriptors: [
      {
        id: "reasoningEffort",
        label: "Effort",
        type: "select",
        options: [
          { id: "low", label: "Low" },
          { id: "high", label: "High", isDefault: true },
        ],
      },
    ],
  },
});

beforeEach(async () => {
  host = startThreadHost(undefined, { features: (core) => [composerFeature(core)] });
  host.setConfig((config) => ({
    ...config,
    providers: config.providers.map((provider) => ({
      ...provider,
      models: [model("gpt-5"), model("gpt-6")],
    })),
  }));
  host.sync({ messages: [message("m1", "user", "Hi"), message("m2", "assistant", "Hello")] });
  answers = [];
  host.machine.textGeneration.askSideQuestion.mockImplementation(
    (input: SideQuestionInput) =>
      new Promise((resolve, reject) => {
        answers.push({
          input,
          answer: (text) => resolve({ requestId: input.requestId, answer: text }),
          fail: (reason) => reject(new Error(reason)),
        });
      }),
  );
  topic = host.bridge.subscribe("composer.sideChat", HERE);
});
afterEach(() => {
  stop();
  stop = () => {};
  host.dispose();
});

const side = () => {
  const { state, lists } = host.bridge.value<Topics["sideChat"]>(topic);
  return { ...state, exchanges: lists.exchanges };
};
const run = async (name: string, payload: Record<string, unknown> = {}) => {
  const answer = await host.bridge.run(`composer.${name}`, { ...HERE, ...payload });
  expect(answer.error).toBeUndefined();
  await host.settle();
  return answer.value as Record<string, unknown>;
};
const ask = (text: string) =>
  run("askSideQuestion", { text, revision: side().draft.revision }).then(({ done }) => done);

describe("a side chat", () => {
  it("asks about the chat without touching it", async () => {
    expect(side()).toMatchObject({ pill: null, canAsk: false, canClear: false, note: null });
    expect(await run("openSideChat")).toEqual({ done: true });
    // Nothing was written yet: there is nothing to come back to.
    expect(side()).toMatchObject({ pill: null, canAsk: true, model: { label: "GPT-5" } });

    expect(await ask("  What is this?  ")).toBe(true);
    expect(answers[0]!.input).toMatchObject({
      threadId: ThreadId.make(THREAD),
      question: "What is this?",
      history: [],
      modelSelection: { instanceId: "codex", model: "gpt-5" },
    });
    expect(side()).toMatchObject({
      pill: { label: "Side chat · Answering…", live: true },
      pending: true,
      canAsk: false,
      draft: { text: "" },
      exchanges: [{ question: "What is this?", answer: null }],
    });

    answers[0]!.answer("A **greeting**.");
    await eventually(() => expect(side().pending).toBe(false));
    expect(side()).toMatchObject({
      pill: { label: "Side chat", live: false },
      canAsk: true,
      exchanges: [{ question: "What is this?", answer: "A **greeting**." }],
    });

    await ask("And now?");
    expect(answers[1]!.input.history).toEqual([
      { question: "What is this?", answer: "A **greeting**." },
    ]);
    expect(host.commands()).toEqual([]);
  });

  it("gives a stopped question back without calling it a failure", async () => {
    await run("openSideChat");
    await ask("Slow?");
    const { revision } = side().draft;
    await run("stopSideQuestion");
    expect(side()).toMatchObject({ pending: false, error: null, draft: { text: "Slow?" } });
    expect(side().draft.revision).toBeGreaterThan(revision);
    expect(host.machine.textGeneration.cancelSideQuestion).toHaveBeenCalledWith({
      requestId: answers[0]!.input.requestId,
    });
    // An answer that comes anyway is nobody's.
    answers[0]!.answer("Late.");
    await host.settle();
    expect(side().exchanges).toEqual([]);
  });

  it("keeps a failed question beside what was typed meanwhile", async () => {
    await run("openSideChat");
    await ask("First?");
    await run("setSideDraft", { text: "Second", revision: side().draft.revision });
    answers[0]!.fail("Text generation failed in answerSideQuestion: The model is busy.");
    await eventually(() => expect(side().pending).toBe(false));
    expect(side()).toMatchObject({
      error: "The model is busy.",
      unsent: "First?",
      canAsk: false,
      draft: { text: "Second" },
    });
    expect(await ask("Second")).toBe(false);
    await run("settleUnsentQuestion", { restore: true });
    expect(side()).toMatchObject({ unsent: null, canAsk: true });
    expect(side().draft.text).toBe("Second\n\nFirst?");
  });

  it("asks nothing the field no longer shows", async () => {
    await run("openSideChat");
    const { revision } = side().draft;
    await ask("One?");
    answers[0]!.fail("No.");
    await eventually(() => expect(side().draft.text).toBe("One?"));
    expect(await run("askSideQuestion", { text: "Old", revision })).toEqual({ done: false });
    expect(await run("setSideDraft", { text: "Old", revision })).toMatchObject({ text: "One?" });
    expect(answers).toHaveLength(1);
  });

  it("ends a question with the connection and says why it cannot ask", async () => {
    await run("openSideChat");
    await ask("Still there?");
    host.goOffline();
    await eventually(() => expect(side().pending).toBe(false));
    expect(side()).toMatchObject({
      canAsk: false,
      error: "Connection lost. Ask again after reconnecting.",
      note: "Reconnect to ask a side question.",
      draft: { text: "Still there?" },
    });
    // The connection is gone, and the next one must not get this question's cancellation.
    expect(host.machine.textGeneration.cancelSideQuestion).not.toHaveBeenCalled();
    expect(await ask("Still there?")).toBe(false);
  });

  it("has a model of its own", async () => {
    await run("openSideChat");
    const models = host.bridge.subscribe("composer.models", {
      ...HERE,
      place: "side-chat",
      tab: null,
      query: "",
      expandedLegacy: [],
    });
    const rows = () => host.bridge.value<Topics["models"]>(models).lists.rows;
    const other = rows().find(({ label }) => label === "GPT-6")!;
    expect(await run("pickModel", { place: "side-chat", rowId: other.id })).toEqual({ done: true });
    expect(rows().find(({ active }) => active)?.label).toBe("GPT-6");
    expect(await run("setTuning", { place: "side-chat", change: "scale", value: "low" })).toEqual({
      done: true,
    });
    await ask("Who are you?");
    expect(answers[0]!.input).toMatchObject({
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-6",
        options: [{ id: "reasoningEffort", value: "low" }],
      },
    });
    const chat = host.bridge.subscribe("composer.chat", HERE);
    expect(host.bridge.value<Topics["chat"]>(chat).state.model?.label).toBe("GPT-5");
    expect(host.commands()).toEqual([]);
  });

  it("opens from the composer with /btw", async () => {
    stop = host.core.composer.start();
    const send = (text: string) =>
      run("send", { text, revision: draft().revision }).then(({ outcome }) => outcome);
    const id = host.bridge.subscribe("composer.draft", HERE);
    const draft = () => host.bridge.value<Topics["draft"]>(id).state;
    await eventually(() => expect(draft().loaded).toBe(true));

    expect(await send("/btw What is this?")).toBe("side-chat");
    expect(draft().text).toBe("");
    expect(answers[0]!.input.question).toBe("What is this?");
    await run("setSideDraft", { text: "Half a", revision: side().draft.revision });
    expect(await send("/btw And this?")).toBe("kept");
    expect(draft().text).toBe("/btw And this?");
    answers[0]!.answer("A greeting.");
    await eventually(() => expect(side().pending).toBe(false));
    expect(await send("/btw")).toBe("side-chat");
    expect(answers).toHaveLength(1);
    // A question from the composer leaves one that is still being written.
    expect(await send("/btw And that?")).toBe("side-chat");
    expect(answers[1]!.input.question).toBe("And that?");
    expect(side().draft.text).toBe("Half a");
  });

  it("goes with its chat, or when a new one is started", async () => {
    await run("openSideChat");
    await ask("Bye?");
    await run("clearSideChat");
    expect(side()).toMatchObject({ pill: null, exchanges: [], pending: false });
    await ask("Again?");
    host.core.composer.forgetChat({ environmentId: ENVIRONMENT, threadId: ThreadId.make(THREAD) });
    await host.settle();
    expect(side()).toMatchObject({ pill: null, exchanges: [], canAsk: false });
    expect(host.machine.textGeneration.cancelSideQuestion).toHaveBeenCalledTimes(2);
  });
});
