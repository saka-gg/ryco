import { scopedThreadKey } from "@ryco/client-runtime/scoped";
import {
  SIDE_QUESTION_CANCELLED,
  SIDE_QUESTION_CONNECTION_LOST,
  type SideChat,
} from "@ryco/client-runtime/state/side-chat";
import type { ModelSelection, ScopedThreadRef } from "@ryco/contracts";
import { WS_METHODS } from "@ryco/contracts/rpc";

import { subscribeAll } from "../../bridge/source.ts";
import { readNodeMethodCapability } from "../../connection/nodeMethodCapability.ts";
import { threadTexts } from "../thread/texts.ts";
import type { ChatFacts, ComposerServices } from "./chatFacts.ts";
import type { ComposerTuningChange } from "./model/composerFooterModel.ts";
import { buildModelPickerModel } from "./model/modelPickerModel.ts";
import { modelControlOf, pickedModel, tunedModel } from "./modelControl.ts";
import type { SideDraft } from "./sideDrafts.ts";

/** What the machine takes (`SideQuestionInput`). */
const MAX_EXCHANGES = 20;
const MAX_QUESTION_CHARS = 16_000;

/** The machine names its own method before the reason, which says nothing to a person. */
const MACHINE_PREFIX = /^Text generation failed in \w+: /;

/** There is something in it to come back to. */
const isBegun = ({ exchanges, pending, draft, failedQuestion }: SideChat) =>
  exchanges.length > 0 || pending !== null || draft.trim() !== "" || failedQuestion !== null;

/**
 * Questions about a chat that do not become part of it: the machine reads the finished replies,
 * answers without any tools, and stores nothing. They live in memory, over screens, until the
 * person starts anew, the chat goes, or the app ends.
 */
export function createSideChats(
  services: ComposerServices,
  facts: (ref: ScopedThreadRef) => {
    readonly read: () => ChatFacts;
    readonly subscribe: (listener: () => void) => () => void;
  },
) {
  const { sideDrafts, apis, newId, readSideQuestions } = services;
  const { store } = sideDrafts;
  /** Stops looking at the machine of a question that waits for its answer. */
  const watching = new Map<string, () => void>();

  const read = (ref: ScopedThreadRef) => facts(ref).read();
  const sideOf = (key: string): SideChat | undefined => store.getState().chatsByThreadKey[key];

  /** Why the machine cannot be asked now, or null when it can. */
  function unavailable({ connected, actionsDisabled, environmentId }: ChatFacts): string | null {
    if (!connected || actionsDisabled || readSideQuestions(environmentId) === null) {
      return threadTexts.read()("side.reconnect");
    }
    const { allowed, reason } = readNodeMethodCapability(
      apis.readConnection(environmentId),
      environmentId,
      WS_METHODS.textGenerationAskSideQuestion,
    );
    return allowed ? null : (reason ?? threadTexts.read()("side.reconnect"));
  }

  /** The chat as the model picker sees it from the side chat: with that one's own model. */
  function modelFacts(chat: ChatFacts, selection: ModelSelection): ChatFacts {
    return {
      ...chat,
      selectedModel: selection,
      driver:
        chat.providers.find(({ instanceId }) => instanceId === selection.instanceId)?.driver ??
        null,
      modelPicker: buildModelPickerModel({
        serverConfig: chat.config,
        currentSelection: selection,
        lockedProviderKey: null,
      }),
      draft: { ...chat.draft, text: "" },
      policyBlocked: false,
    };
  }
  const readModel = (ref: ScopedThreadRef): ChatFacts => {
    const chat = read(ref);
    const selection = sideOf(chat.key)?.modelSelection ?? chat.selectedModel;
    return selection === null ? chat : modelFacts(chat, selection);
  };

  /** Why the last question has no answer; stopping one is no failure. */
  function errorOf({ error }: SideChat): string | null {
    if (error === SIDE_QUESTION_CANCELLED) return null;
    return error === SIDE_QUESTION_CONNECTION_LOST
      ? threadTexts.read()("side.connectionLost")
      : (error?.replace(MACHINE_PREFIX, "") ?? null);
  }

  const isFull = ({ exchanges }: SideChat) => exchanges.length > MAX_EXCHANGES;

  /** Opens the side chat, a new one on the chat's model. False while no model is known. */
  function open(ref: ScopedThreadRef, question?: string): boolean {
    const { key, selectedModel, thread } = read(ref);
    if (thread === undefined || selectedModel === null) return false;
    store.getState().open(key, selectedModel, question);
    return true;
  }

  /** Asks what the draft holds. */
  function ask(ref: ScopedThreadRef): boolean {
    const chat = read(ref);
    const { key, environmentId } = chat;
    const side = sideOf(key);
    const api = readSideQuestions(environmentId);
    const question = side?.draft.trim() ?? "";
    if (!side || side.pending || side.failedQuestion || isFull(side) || question === "") {
      return false;
    }
    if (api === null || unavailable(chat) !== null || question.length > MAX_QUESTION_CHARS) {
      return false;
    }
    void store
      .getState()
      .ask(key, { threadId: ref.threadId, requestId: newId(), api })
      .finally(() => {
        // A question asked after this one watches for itself.
        if (sideOf(key)?.pending) return;
        watching.get(key)?.();
        watching.delete(key);
      });
    watching.get(key)?.();
    watching.set(
      key,
      facts(ref).subscribe(() => {
        if (sideOf(key)?.pending && unavailable(read(ref)) !== null) {
          store.getState().disconnect(key);
        }
      }),
    );
    return true;
  }

  return {
    open,
    readModel,
    /** The chat has something a side chat can be about, and a model to ask. */
    isOffered: ({ thread, unstarted, selectedModel }: ChatFacts) =>
      thread !== undefined && unstarted === null && selectedModel !== null,
    /** Why `/btw` with this question cannot be carried out, or null after opening and asking it. */
    begin: (chat: ChatFacts, question: string): string | null => {
      const t = threadTexts.read();
      const side = sideOf(chat.key);
      if (question !== "") {
        if (side?.pending) return t("side.busy");
        if (side?.failedQuestion) return t("side.unsentFirst");
        if (side && isFull(side)) return t("side.full");
        const reason = unavailable(chat);
        if (reason !== null) return reason;
        if (question.length > MAX_QUESTION_CHARS) return t("side.tooLong");
      }
      const unasked = side?.draft ?? "";
      if (!open(chat.ref, question === "" ? undefined : question)) return t("side.noModel");
      if (question !== "") {
        ask(chat.ref);
        // One that was still being written waits on.
        if (unasked !== "") store.getState().setDraft(chat.key, unasked);
      }
      return null;
    },
    setDraft: (key: string, draft: SideDraft): SideDraft => {
      sideDrafts.write(key, draft);
      return sideDrafts.read(key);
    },
    ask: (ref: ScopedThreadRef, draft: SideDraft): boolean =>
      // Text that was replaced meanwhile is not what the person sees: nothing is asked.
      sideDrafts.write(scopedThreadKey(ref), draft) && ask(ref),
    stop: (key: string) => store.getState().cancel(key),
    clear: (key: string) => store.getState().clear(key),
    settleUnsent: (key: string, restore: boolean) => {
      const { restoreFailedQuestion, discardFailedQuestion } = store.getState();
      (restore ? restoreFailedQuestion : discardFailedQuestion)(key);
    },
    pickModel: (ref: ScopedThreadRef, rowId: string): boolean => {
      const chat = readModel(ref);
      const selection = pickedModel(chat, rowId);
      if (selection === null || !open(ref)) return false;
      store.getState().setModel(chat.key, selection);
      return true;
    },
    tune: (ref: ScopedThreadRef, change: ComposerTuningChange): boolean => {
      const chat = readModel(ref);
      const selection = tunedModel(chat, change);
      if (selection === null || !open(ref)) return false;
      store.getState().setModel(chat.key, selection);
      return true;
    },
    state: (chat: ChatFacts) => {
      const t = threadTexts.read();
      const side = sideOf(chat.key);
      const draft = sideDrafts.read(chat.key);
      const reason = unavailable(chat);
      const pending = side?.pending ?? null;
      const full = side !== undefined && isFull(side);
      const unsent = side?.failedQuestion ?? null;
      const error = side ? errorOf(side) : null;
      const blocked =
        unsent !== null
          ? t("side.unsentFirst")
          : full
            ? t("side.full")
            : draft.text.trim().length > MAX_QUESTION_CHARS
              ? t("side.tooLong")
              : reason;
      return {
        state: {
          pill:
            side && isBegun(side)
              ? { label: t(pending ? "side.answering" : "side.title"), live: pending !== null }
              : null,
          draft,
          pending: pending !== null,
          canAsk: side !== undefined && pending === null && blocked === null,
          canClear: side !== undefined && isBegun(side),
          error,
          // Nothing is wrong while it answers.
          note: pending === null && blocked !== error ? blocked : null,
          unsent,
          model: modelControlOf(readModel(chat.ref)),
        },
        lists: {
          exchanges: [
            ...(side?.exchanges ?? []).map(({ requestId, question, answer }) => ({
              id: requestId,
              question,
              answer: answer as string | null,
            })),
            ...(pending
              ? [{ id: pending.requestId, question: pending.question, answer: null }]
              : []),
          ],
        },
      };
    },
    /** Beside the chat's own facts. */
    subscribe: (listener: () => void) =>
      subscribeAll([(changed) => store.subscribe(changed), threadTexts.subscribe], listener),
    forget: (key: string) => {
      watching.get(key)?.();
      watching.delete(key);
      sideDrafts.forget(key);
    },
    keys: () => Object.keys(store.getState().chatsByThreadKey),
    /** The core stops: no question is left to answer. */
    dispose: () => {
      for (const key of Object.keys(store.getState().chatsByThreadKey))
        store.getState().cancel(key);
      for (const stop of watching.values()) stop();
      watching.clear();
    },
  };
}

export type SideChats = ReturnType<typeof createSideChats>;
