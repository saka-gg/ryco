import { i18n } from "@ryco/client-runtime/i18n";
import { mobileVoiceMessages } from "@ryco/client-runtime/i18n/messages/mobileVoice";
import {
  createReadAloudController,
  READ_ALOUD_RATE_CHOICES,
  readAloudKey,
  speakableParagraphs,
} from "@ryco/client-runtime/read-aloud";
import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import { loadWholeMessageText } from "@ryco/client-runtime/state/session";
import {
  selectThreadByRef,
  setWholeMessageText,
  useStore,
} from "@ryco/client-runtime/state/threads";
import { EnvironmentId, ThreadId } from "@ryco/contracts/base-schemas";

import { failureOf, type TopicSource, type TopicValue } from "../../bridge/implement.ts";
import { createCell, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { threadServices } from "../thread/services.ts";
import { voiceContract } from "./contract.ts";
import { latestReply } from "./model/latestReply.ts";
import {
  bindReadAloudSystemEvents,
  createNativeReadAloudEngine,
  type AppStateStatusLike,
  type NativeAudioEvent,
  type NativeUtteranceEvent,
  type RycoReadAloudNativeModule,
} from "./model/nativeReadAloud.ts";
import { rateLabel } from "./model/rateLabel.ts";

type ReaderTopic = (typeof voiceContract)["topics"]["reader"];
type ReaderState = TopicValue<ReaderTopic>["state"];
type ChatParams = { readonly environmentId: string; readonly threadId: string };

const readFailure = failureOf(voiceContract.commands.toggleReading);
/** Enough of a reply to tell its language by. */
const SAMPLE_LENGTH = 400;
const words = () => i18n.translator(i18n.getSnapshot(), mobileVoiceMessages);

export const chatKeyOf = ({ environmentId, threadId }: ChatParams) =>
  scopedThreadKey(scopeThreadRef(EnvironmentId.make(environmentId), ThreadId.make(threadId)));

/** Something that listens to the synthesizer or to the phone's audio. */
function listeners<Event>() {
  const known = new Set<(event: Event) => void>();
  return {
    add: (listener: (event: Event) => void) => {
      known.add(listener);
      return { remove: () => known.delete(listener) };
    },
    tell: (event: Event) => {
      for (const listener of [...known]) listener(event);
    },
  };
}

/**
 * The app's one reader: the player every Ryco client shares, speaking through the app's
 * synthesizer. What to say is part of the topic's state, and the app reports how it ended.
 */
export function createReplyReader(core: PhoneCore) {
  const { preferences } = core;
  const { appLifecycle } = core.platform;
  const utterances = listeners<NativeUtteranceEvent>();
  const audio = listeners<NativeAudioEvent>();
  const utterance = createCell<ReaderState["utterance"]>(null);
  /** The reply that is or was read, and whether its whole text is still on its way. */
  const subject = createCell<
    (ChatParams & { messageId: string; key: string; sample: string }) | null
  >(null);
  const loading = createCell<string | null>(null);
  let isDictating = () => false;

  const setPaused = (isPaused: boolean) => {
    const current = utterance.read();
    if (current !== null) utterance.write({ ...current, isPaused });
  };
  const native: Pick<
    RycoReadAloudNativeModule,
    "speak" | "pause" | "resume" | "stop" | "addListener"
  > = {
    speak: (id, text, rate, voice) => utterance.write({ id, text, rate, voice, isPaused: false }),
    pause: () => setPaused(true),
    resume: () => setPaused(false),
    stop: () => utterance.write(null),
    addListener: ((event: "onUtterance" | "onAudioEvent", listener: (value: never) => void) =>
      event === "onUtterance"
        ? utterances.add(listener as (value: NativeUtteranceEvent) => void)
        : audio.add(
            listener as (value: NativeAudioEvent) => void,
          )) as RycoReadAloudNativeModule["addListener"],
  };
  const controller = createReadAloudController({
    engine: () => createNativeReadAloudEngine(native),
    settings: () => ({ ...preferences.readAloudSettingsOf(), isRefined: true }),
    locale: () => i18n.getSnapshot().selection.locale,
  });
  const player = controller.player();
  // For the core's lifetime, as the controller.
  bindReadAloudSystemEvents({
    player,
    native,
    appState: {
      current: () => (appLifecycle.isForeground() ? "active" : "background"),
      subscribe: (listener) =>
        appLifecycle.subscribe((event) => {
          const state: AppStateStatusLike | null =
            event === "background" ? "background" : event === "foreground" ? "active" : null;
          if (state !== null) listener(state);
        }),
    },
  });

  const stop = () => {
    loading.write(null);
    controller.stop();
  };

  const { sharingMode } = core.settings;
  /** Its text left the screen because others look on; they must not hear it either. */
  const stopIfHidden = () => {
    const about = subject.read();
    const isBusy = loading.read() !== null || player.getSnapshot().key !== null;
    if (isBusy && about !== null && sharingMode.isHidden(about)) stop();
  };
  // For the core's lifetime. The tags are the threads store's.
  subscribeAll([sharingMode.subscribe, (changed) => useStore.subscribe(changed)], stopIfHidden);

  const toggle = async (chat: ChatParams, messageId: string | null) => {
    const t = words();
    const ref = scopeThreadRef(
      EnvironmentId.make(chat.environmentId),
      ThreadId.make(chat.threadId),
    );
    if (sharingMode.isHidden(chat)) throw readFailure("nothing-to-read", t("read.gone"));
    const messages = selectThreadByRef(useStore.getState(), ref)?.messages ?? [];
    const message =
      messageId === null
        ? latestReply(messages)
        : (messages.find(({ id }) => id === messageId) ?? null);
    if (message === null) {
      throw readFailure("nothing-to-read", t(messageId === null ? "read.noReply" : "read.gone"));
    }
    const key = readAloudKey(chatKeyOf(chat), message.id);
    if (loading.read() === key || player.getSnapshot().key === key) return stop();
    if (isDictating()) throw readFailure("dictating", t("read.dictating"));
    controller.stop();
    const about = { ...chat, messageId: message.id, key };
    subject.write({ ...about, sample: "" });
    let markdown = message.text;
    if (message.textPreview !== undefined) {
      loading.write(key);
      try {
        const { text } = await loadWholeMessageText({
          environmentId: ref.environmentId,
          threadId: ref.threadId,
          messageId: message.id,
          read: threadServices(core).readApi(ref.environmentId)?.orchestration.getMessageText,
          apply: (whole) =>
            useStore.setState((state) => setWholeMessageText(state, ref, message.id, whole)),
        });
        markdown = text;
      } catch {
        // The machine is away: the part that shows is read.
      }
      // Stopped, or another reply was started, while this one loaded.
      if (loading.read() !== key) return;
      loading.write(null);
    }
    const { skipCode } = preferences.readAloudSettingsOf();
    const sample = speakableParagraphs(markdown, { skipCode, isRefined: true }).join(" ");
    subject.write({ ...about, sample: sample.slice(0, SAMPLE_LENGTH) });
    controller.toggle(key, markdown);
    // A reply of nothing but code has nothing to say.
    if (player.getSnapshot().key !== key) throw readFailure("nothing-to-read", t("read.nothing"));
  };

  const read = (): ReaderState => {
    const t = words();
    const snapshot = player.getSnapshot();
    const about = subject.read();
    const isLoading = about !== null && loading.read() === about.key;
    const isReading = about !== null && snapshot.key === about.key;
    const { rate } = preferences.readAloudSettingsOf();
    const phase = isLoading ? "loading" : snapshot.status === "paused" ? "paused" : "speaking";
    return {
      reply:
        about !== null && (isLoading || isReading)
          ? {
              environmentId: about.environmentId,
              threadId: about.threadId,
              messageId: about.messageId,
              phase,
              sample: about.sample,
              progress: snapshot.total === 0 ? 0 : snapshot.segment / snapshot.total,
            }
          : null,
      utterance: utterance.read(),
      error: snapshot.error === null ? null : t("read.failedDetail"),
      labels: {
        start: t("read.start"),
        stop: t("read.stop"),
        pause: t("read.pause"),
        resume: t("read.resume"),
        title: t(
          phase === "loading" ? "read.loading" : phase === "paused" ? "read.paused" : "read.title",
        ),
        show: t("read.show"),
        speed: t("read.speed"),
        failed: t("read.failed"),
      },
      rates: (READ_ALOUD_RATE_CHOICES.includes(rate)
        ? READ_ALOUD_RATE_CHOICES
        : [...READ_ALOUD_RATE_CHOICES, rate].toSorted((left, right) => left - right)
      ).map((choice) => ({ rate: choice, label: rateLabel(choice), isSelected: choice === rate })),
    };
  };

  const source: TopicSource<ReaderTopic> = {
    read: () => ({ state: read(), lists: {} }),
    subscribe: (changed) =>
      subscribeAll(
        [
          player.subscribe,
          utterance.subscribe,
          loading.subscribe,
          preferences.subscribePreferences,
          i18n.subscribe,
        ],
        changed,
      ),
  };

  return {
    source,
    toggle,
    stop,
    pause: player.pause,
    resume: player.resume,
    stopInChat: (chat: ChatParams) => {
      const about = subject.read();
      if (about !== null && chatKeyOf(about) === chatKeyOf(chat)) stop();
    },
    setRate: (rate: number) => {
      preferences.updatePreferences({ readAloudRate: rate });
      // The piece being said starts over at the new speed; a paused one keeps its own.
      if (player.getSnapshot().status === "speaking") player.skip(0);
    },
    utteranceEnded: (id: string, finished: boolean) => {
      if (utterance.read()?.id !== id) return;
      utterance.write(null);
      utterances.tell({ id, state: finished ? "finished" : "failed" });
    },
    audioChanged: audio.tell,
    /** Dictation wants the audio for itself. */
    yieldTo: (dictating: () => boolean) => {
      isDictating = dictating;
    },
  };
}

export type ReplyReader = ReturnType<typeof createReplyReader>;
