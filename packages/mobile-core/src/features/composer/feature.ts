import {
  APPROVAL_REDIRECT_PLACEHOLDER,
  parseThreadGoalSlashCommand,
} from "@ryco/client-runtime/state/composer";

import {
  describeQueueHold,
  providerSteering,
  type FollowUpQueueRow,
} from "@ryco/client-runtime/state/message-queue";
import { FORK_ORIGIN_COPY } from "@ryco/client-runtime/state/session";
import { deriveContextWindowUsage } from "@ryco/client-runtime/state/session/contextWindow";
import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import { EnvironmentId, ThreadId } from "@ryco/contracts/base-schemas";
import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@ryco/contracts/orchestration";

import { failureOf, implementFeature, type Feature } from "../../bridge/implement.ts";
import { derived, every, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { threadComposerSeat } from "../thread/composerPort.ts";
import {
  contextHandoffModelLabel,
  derivePendingComposerHandoff,
} from "../thread/model/contextHandoffModel.ts";
import { attachmentRowsOf, KEPT_ATTACHMENT_PREFIX } from "./attachments.ts";
import type { ChatFacts } from "./chatFacts.ts";
import { composerContract } from "./contract.ts";
import type { ComposerCommandItem } from "./model/composerCommandMenuModel.ts";
import { composerPlaceholder, type ComposerTuningChange } from "./model/composerFooterModel.ts";
import { composerButtons, composerDelivery, composerNotices } from "./model/composerGate.ts";
import type { ModelPickerRow } from "./model/modelPickerTabsModel.ts";
import {
  accessControlOf,
  contextWindowSizeOf,
  modelControlOf,
  modelListOf,
} from "./modelControl.ts";
import { contextWindowModelLimitOf, summarizeContextWindow } from "./model/contextWindowSummary.ts";
import { queueRowOffers } from "./queueActions.ts";
import { createThreadComposerPort } from "./threadPort.ts";
import { isUnstartedRef } from "./unstartedChats.ts";
import { usageLimitOf } from "./usageLimit.ts";

type Topics = (typeof composerContract)["topics"];
type Commands = (typeof composerContract)["commands"];
type ChatParams = Topics["chat"]["params"]["Type"];

/** A usage limit counts down to its reset without anything else changing. */
const USAGE_LIMIT_REFRESH_MS = 30_000;

const refOf = ({ environmentId, threadId }: ChatParams) =>
  scopeThreadRef(EnvironmentId.make(environmentId), ThreadId.make(threadId));

const done = (value: boolean) => ({ done: value });

function handoffOf(chat: ChatFacts) {
  const handoff = derivePendingComposerHandoff({
    activities: chat.activities,
    threadStarted: chat.started,
    canonicalSelection: chat.canonicalModel,
    targetSelection: chat.selectedModel,
    serverConfig: chat.config,
  });
  if (handoff === null) return null;
  if (handoff.kind === "fork") {
    const label = FORK_ORIGIN_COPY.handoffPending;
    return { label, accessibilityLabel: label, models: null };
  }
  const modelOf = (endpoint: typeof handoff.source) => ({
    label: contextHandoffModelLabel(endpoint),
    provider: endpoint.driverKind,
  });
  return {
    label: "Next message hands off context",
    accessibilityLabel: handoff.accessibilityLabel,
    models: { from: modelOf(handoff.source), to: modelOf(handoff.target) },
  };
}

function contextUseOf(chat: ChatFacts) {
  const { activities, providers, selectedModel } = chat;
  // Claude names the size of its window only when a turn has ended. Until then it is the one the
  // model pill shows, chosen or the model's default.
  const usage = summarizeContextWindow(
    deriveContextWindowUsage(
      activities,
      contextWindowSizeOf(chat),
      contextWindowModelLimitOf(providers, selectedModel),
    ),
  );
  return {
    percent: usage === null || usage.fraction === null ? null : Math.round(usage.fraction * 100),
    accessibilityLabel:
      usage === null ? "Context window use not known yet" : `Context window ${usage.label}`,
  };
}

function chatState(chat: ChatFacts, warningsEnabled: boolean) {
  const { thread, selectedModel, running, canStop, session } = chat;
  const redirects =
    thread !== undefined &&
    selectedModel !== null &&
    chat.redirectFor(
      {
        modelSelection: selectedModel,
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        tokenMode: chat.tokenMode,
      },
      "",
    ).kind !== "none";
  const { stopping, block, seat } = chat;
  const delivery = seat
    ? { route: seat.queueing ? ("later" as const) : ("now" as const), note: seat.note }
    : composerDelivery({
        socketConnected: chat.socketConnected,
        connected: chat.connected,
        waits: chat.threadBusy || chat.serverQueueWaiting,
        machine: chat.machine?.label ?? null,
      });
  const { error } = session;
  const sending = session.sending || seat?.started === true;
  return {
    phase: chat.phase,
    placeholder: composerPlaceholder({
      running,
      override: redirects ? APPROVAL_REDIRECT_PLACEHOLDER : seat?.placeholder,
    }),
    buttons: composerButtons({ running, canStop, stopping, redirects, block, sending }),
    notices: composerNotices({ storage: chat.storageProblem, block, delivery, error }),
    delivery: delivery.route,
    sending,
    running,
    editingQueued: chat.edit.active !== null,
    handoff: handoffOf(chat),
    model: modelControlOf(chat),
    access: accessControlOf(chat),
    contextUse: contextUseOf(chat),
    controlsEnabled: !chat.policyBlocked && !session.changingPolicy,
    usageLimit: usageLimitOf(chat, warningsEnabled),
  };
}

const queueRowOf = (chat: ChatFacts, row: FollowUpQueueRow) => ({
  id: row.id,
  text: row.summary,
  status: row.status === "moving" ? ("queuing" as const) : row.status,
  onThisPhone: row.source === "local",
  ...queueRowOffers(chat, row),
});

function queueState(chat: ChatFacts) {
  const { hold, rows } = chat.queue;
  const held = hold && describeQueueHold(hold);
  const activeInstance =
    chat.thread?.session?.providerInstanceId ?? chat.canonicalModel?.instanceId;
  return {
    title: held?.title ?? "Queued",
    detail: held?.detail ?? null,
    canPause: hold === null && rows.some((row) => row.source === "server"),
    canResume: hold !== null,
    steerRestarts:
      providerSteering(chat.providers.find(({ instanceId }) => instanceId === activeInstance)) ===
      "restart",
  };
}

const modelRowOf = (row: ModelPickerRow) =>
  row.kind === "legacy"
    ? {
        id: row.key,
        kind: row.kind,
        label: "Legacy models",
        detail: row.countLabel,
        provider: null,
        active: false,
        favorite: false,
        expanded: row.expanded,
        disabledReason: null,
      }
    : {
        id: row.key,
        kind: row.kind,
        label: row.entry.label,
        detail: row.detail,
        provider: row.showProvider ? row.entry.providerDriver : null,
        active: row.active,
        favorite: row.isFavorite,
        expanded: false,
        disabledReason: row.entry.disabledReason,
      };

function suggestionKind(item: ComposerCommandItem) {
  switch (item.type) {
    case "path":
      return item.kind === "directory" ? ("folder" as const) : ("file" as const);
    case "thread":
      return "chat" as const;
    case "skill":
      return "skill" as const;
    case "slash-command":
    case "provider-slash-command":
      return "command" as const;
  }
}

function tuningChangeOf(
  chat: ChatFacts,
  { change, value }: Commands["setTuning"]["payload"]["Type"],
): ComposerTuningChange | null {
  const dial = modelControlOf(chat)?.dial;
  if (!dial) return null;
  switch (change) {
    case "scale":
      if (!dial.scale?.stops.some((stop) => stop.id === value)) return null;
      return dial.scale.kind === "effort"
        ? { kind: "effort", value }
        : { kind: "thinking", enabled: value !== "off" };
    case "thinking":
      return dial.thinking === null ? null : { kind: "thinking", enabled: value === "on" };
    case "speed":
      return value === "standard" || value === "fast" || value === "ultrafast"
        ? { kind: "speed", tier: value }
        : null;
    case "context-window":
      return { kind: "contextWindow", value };
    case "reset":
      return { kind: "reset" };
  }
}

const outOfDate = failureOf(composerContract.commands.acceptSuggestion);

export function composerFeature(core: PhoneCore): Feature {
  const { composer } = core;
  const { services, questions, models, queue, suggestions, attachments, sideChats } = composer;
  const { drafts, sessions, uploads, preferences } = services;
  threadComposerSeat(core).connect(createThreadComposerPort(composer));
  const { supervisor } = core.registry.driver;

  /** A topic read from the chat's facts, computed again only when one of them may have changed. */
  const chatTopic = <Value>(params: ChatParams, read: (chat: ChatFacts) => Value) => {
    const facts = composer.chat(refOf(params));
    return { read: () => read(facts.read()), subscribe: facts.subscribe };
  };

  /** One that changes with the side chat as well. */
  const besideChat = <Value>({ read, subscribe }: ReturnType<typeof chatTopic<Value>>) => ({
    read,
    subscribe: (onChange: () => void) => subscribeAll([subscribe, sideChats.subscribe], onChange),
  });

  /** The facts a model picker changes, by whose model it shows. */
  const pickerFacts = (payload: ChatParams & { readonly place: "chat" | "side-chat" }) =>
    payload.place === "side-chat"
      ? sideChats.readModel(refOf(payload))
      : composer.chat(refOf(payload)).read();

  return implementFeature(composerContract, {
    topics: {
      draft: (params) =>
        chatTopic(params, (chat) => ({
          state: {
            loaded: drafts.isLoaded(),
            text: chat.draft.text,
            revision: chat.draft.revision,
            acceptsFiles: uploads.maxBytes(chat.environmentId) !== null,
            freeSlots: Math.max(
              0,
              PROVIDER_SEND_TURN_MAX_ATTACHMENTS - attachmentRowsOf(chat, services).length,
            ),
          },
          lists: { attachments: attachmentRowsOf(chat, services) },
        })),
      chat: (params) => {
        const source = chatTopic(params, (chat) => ({
          state: chatState(chat, preferences.isUsageLimitWarningsEnabled()),
          lists: {},
        }));
        return {
          read: source.read,
          subscribe: (onChange) => {
            const ref = refOf(params);
            const release = isUnstartedRef(ref)
              ? () => {}
              : supervisor.retainThreadDetailSubscription(ref.environmentId, ref.threadId);
            const leave = composer.watch(ref);
            const stop = subscribeAll([source.subscribe, every(USAGE_LIMIT_REFRESH_MS)], onChange);
            return () => {
              stop();
              leave();
              release();
            };
          },
        };
      },
      queue: (params) =>
        chatTopic(params, (chat) => ({
          state: queueState(chat),
          lists: { rows: chat.queue.rows.map((row) => queueRowOf(chat, row)) },
        })),
      models: (params) => {
        const list = derived(
          (input: Pick<ChatFacts, "modelPicker" | "selectedModel" | "favorites">) =>
            modelListOf(input, params),
        );
        const ref = refOf(params);
        const isSide = params.place === "side-chat";
        const source = chatTopic(params, (chat) => {
          const { modelPicker, selectedModel, favorites } = isSide
            ? sideChats.readModel(ref)
            : chat;
          const shown = list({ modelPicker, selectedModel, favorites });
          return {
            state: {
              loading: modelPicker === null || modelPicker.loading,
              tabs: (shown?.tabs ?? []).map(({ id, label, providerDriver }) => ({
                id,
                label,
                provider: providerDriver,
              })),
              openTab: shown?.openTab ?? null,
              lockNotice: modelPicker?.lockNotice ?? null,
              notices: shown?.notices ?? [],
              emptyMessage: shown?.emptyMessage ?? null,
            },
            lists: { rows: (shown?.rows ?? []).map(modelRowOf) },
          };
        });
        return isSide ? besideChat(source) : source;
      },
      sideChat: (params) => besideChat(chatTopic(params, sideChats.state)),
      suggestions: (params) => {
        const source = chatTopic(params, (chat) => {
          const { items, ...state } = suggestions.read(chat);
          return {
            state,
            lists: {
              items: items.map((item) => ({
                id: item.id,
                kind: suggestionKind(item),
                label: item.label,
                detail: item.description,
              })),
            },
          };
        });
        return {
          read: source.read,
          subscribe: (onChange) =>
            subscribeAll([source.subscribe, suggestions.subscribe], onChange),
        };
      },
      questions: () => ({
        read: () => ({ state: {}, lists: { open: questions.read() } }),
        subscribe: questions.subscribe,
      }),
    },
    commands: {
      setDraft: async (payload) => {
        const { key } = composer.chat(refOf(payload)).read();
        drafts.push(key, payload.text, payload.revision);
        const { text, revision } = drafts.read(key);
        return { text, revision };
      },
      send: async (payload) => ({ outcome: await composer.send(refOf(payload), payload) }),
      prepare: async (payload) => {
        composer.prepare(refOf(payload));
        return {};
      },
      stop: async (payload) => done(await composer.stop(refOf(payload))),
      dismissError: async (payload) => {
        sessions.update(refOf(payload), { error: null });
        return {};
      },
      changeQueued: async (payload) =>
        done(await queue.run(refOf(payload), payload.messageId, payload.action)),
      pauseQueue: async (payload) => done(await queue.setPaused(refOf(payload), payload.paused)),
      cancelEdit: async (payload) => done(queue.cancelEdit(refOf(payload))),
      pickModel: async (payload) => {
        const picks = payload.place === "side-chat" ? sideChats.pickModel : models.pick;
        return done(await picks(refOf(payload), payload.rowId));
      },
      toggleFavoriteModel: async (payload) =>
        done(models.toggleFavorite(pickerFacts(payload), payload.rowId)),
      setTuning: async (payload) => {
        const change = tuningChangeOf(pickerFacts(payload), payload);
        const tune = payload.place === "side-chat" ? sideChats.tune : models.tune;
        return done(change !== null && (await tune(refOf(payload), change)));
      },
      openSideChat: async (payload) => done(sideChats.open(refOf(payload))),
      setSideDraft: async (payload) => sideChats.setDraft(scopedThreadKey(refOf(payload)), payload),
      askSideQuestion: async (payload) => done(sideChats.ask(refOf(payload), payload)),
      stopSideQuestion: async (payload) => {
        sideChats.stop(scopedThreadKey(refOf(payload)));
        return {};
      },
      clearSideChat: async (payload) => {
        sideChats.clear(scopedThreadKey(refOf(payload)));
        return {};
      },
      settleUnsentQuestion: async (payload) => {
        sideChats.settleUnsent(scopedThreadKey(refOf(payload)), payload.restore);
        return {};
      },
      setModelOption: async (payload) => {
        const ref = refOf(payload);
        const option = modelControlOf(composer.chat(ref).read())?.options.find(
          ({ id }) => id === payload.optionId,
        );
        if (!option) return done(false);
        const value = option.kind === "boolean" ? payload.value === "on" : payload.value;
        return done(await models.setOption(ref, option.id, value));
      },
      setPolicy: async (payload) =>
        done(await models.setPolicy(refOf(payload), payload.policy, payload.value)),
      usageLimitAction: async (payload) =>
        done(await composer.usageLimit(refOf(payload), payload.action)),
      suggest: async (payload) => {
        const ref = refOf(payload);
        suggestions.suggest(ref, payload.text, payload.cursor);
        return {
          chips: suggestions.chips(ref, payload.text),
          goal: !isUnstartedRef(ref) && parseThreadGoalSlashCommand(payload.text) !== null,
        };
      },
      acceptSuggestion: async (payload) => {
        const ref = refOf(payload);
        const picked = suggestions.accept(ref, payload.id, payload.text, payload.cursor);
        if (picked === null) {
          throw outOfDate("out-of-date", "The text changed since this was suggested.");
        }
        const { text, cursor, action } = picked;
        // Not awaited: the field takes its new text now, and a failure shows in the chat's error.
        if (action?.kind === "interaction-mode") void models.setPolicy(ref, "mode", action.mode);
        return {
          text,
          cursor,
          opensModelPicker: action?.kind === "open-model-picker",
          opensSideChat: action?.kind === "open-side-chat" && sideChats.open(ref),
        };
      },
      beginAttachments: (payload) => ({
        ids: attachments.begin(refOf(payload), payload.files),
      }),
      finishAttachment: ({ id, outcome, ...payload }) =>
        done(
          outcome.kind === "copied"
            ? attachments.finish(refOf(payload), id, outcome.file)
            : attachments.fail(refOf(payload), id, outcome.problem),
        ),
      removeAttachment: async (payload) => {
        const { id } = payload;
        const ref = refOf(payload);
        return done(
          id.startsWith(KEPT_ATTACHMENT_PREFIX)
            ? queue.dropKeptAttachment(ref, id.slice(KEPT_ATTACHMENT_PREFIX.length))
            : attachments.remove(ref, id),
        );
      },
      retryAttachment: async (payload) => done(attachments.retry(refOf(payload), payload.id)),
      answerQuestion: async ({ id, choice }) => {
        questions.answer(id, choice);
        return {};
      },
    },
  });
}
