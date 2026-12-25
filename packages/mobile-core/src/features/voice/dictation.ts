import {
  chooseDictationLocale,
  createDictationController,
  isDictationActive,
  type DictationAnchor,
  type DictationController,
  type DictationEngine,
  type DictationEngineEvents,
  type DictationErrorCode,
} from "@ryco/client-runtime/dictation";
import { i18n } from "@ryco/client-runtime/i18n";
import { mobileVoiceMessages } from "@ryco/client-runtime/i18n/messages/mobileVoice";

import type { TopicSource, TopicValue } from "../../bridge/implement.ts";
import { createCell, subscribeAll } from "../../bridge/source.ts";
import type { DictationEvent, voiceContract } from "./contract.ts";
import { chatKeyOf } from "./reader.ts";

type DictationTopic = (typeof voiceContract)["topics"]["dictation"];
type DictationState = TopicValue<DictationTopic>["state"];
type ChatParams = { readonly environmentId: string; readonly threadId: string };

/** What a failure means for the person, for those that need a sentence. */
function failureText(code: DictationErrorCode | null) {
  switch (code) {
    case "not-allowed":
      return { text: "dictate.error.permission", settings: true } as const;
    case "audio-capture":
      return { text: "dictate.error.microphone", settings: false } as const;
    case "language-not-supported":
      return { text: "dictate.error.language", settings: true } as const;
    case "service-not-allowed":
      return { text: "dictate.error.service", settings: false } as const;
    default:
      return { text: "dictate.error.unknown", settings: false } as const;
  }
}

/**
 * Dictation into the composers, by the controller every Ryco client shares. The app records and
 * recognizes on the phone and reports what it heard; where the words go is decided here.
 */
export function createDictation(input: { readonly onStart: () => void }) {
  let nextRun = 0;
  /** One microphone: the recording that goes on now. */
  let recording: { readonly id: string; readonly events: DictationEngineEvents } | null = null;

  const createSeat = () => {
    const run = createCell<string | null>(null);
    const draft = createCell<DictationState["draft"]>(null);
    let anchor: DictationAnchor = { text: "", start: 0, end: 0 };
    let failure: DictationErrorCode | null = null;

    const engine: DictationEngine = {
      surface: "phone",
      provider: null,
      start: (events) => {
        nextRun += 1;
        const id = `dictation-${nextRun}`;
        const over = () => {
          if (recording?.id === id) recording = null;
          if (run.read() === id) run.write(null);
        };
        failure = null;
        recording = {
          id,
          events: {
            ...events,
            onError: (code) => {
              failure = code;
              events.onError(code);
            },
            onEnd: () => {
              over();
              events.onEnd();
            },
          },
        };
        run.write(id);
        // The phase in the topic tells the app to finish; `over` takes the recording away from it.
        return { finish: () => undefined, cancel: over };
      },
    };
    const controller: DictationController = createDictationController({
      resolveEngine: () => ({ ok: true, engine }),
      draft: {
        read: () => anchor,
        write: ({ text, cursor }) =>
          draft.write({ revision: (draft.read()?.revision ?? 0) + 1, text, cursor }),
      },
    });
    const read = (): DictationState => {
      const t = i18n.translator(i18n.getSnapshot(), mobileVoiceMessages);
      const { phase } = controller.getSnapshot().state;
      const wrong = phase === "error" ? failureText(failure) : null;
      return {
        phase,
        run: run.read(),
        draft: draft.read(),
        message:
          wrong !== null
            ? t(wrong.text)
            : t(
                phase === "finishing"
                  ? "dictate.finishing"
                  : phase === "listening"
                    ? "dictate.listening"
                    : "dictate.preparing",
              ),
        settingsLabel: wrong?.settings === true ? t("dictate.settings") : null,
        labels: {
          start: t("dictate.start"),
          startHint: t("dictate.startHint"),
          finish: t("dictate.finish"),
          cancel: t("dictate.cancel"),
          dismiss: t("dictate.dismiss"),
        },
      };
    };
    const source: TopicSource<DictationTopic> = {
      read: () => ({ state: read(), lists: {} }),
      subscribe: (changed) =>
        subscribeAll(
          [controller.subscribe, run.subscribe, draft.subscribe, i18n.subscribe],
          changed,
        ),
    };
    return {
      source,
      controller,
      start: (from: DictationAnchor) => {
        anchor = from;
        controller.start();
      },
      /** Ends it where it is: what shows stays, what is still being worked out does not come. */
      keep: () => {
        controller.dispose();
        controller.cancel();
      },
    };
  };

  const seats = new Map<string, ReturnType<typeof createSeat>>();
  const seatOf = (chat: ChatParams) => {
    const key = chatKeyOf(chat);
    let seat = seats.get(key);
    if (seat === undefined) {
      seat = createSeat();
      seats.set(key, seat);
    }
    return seat;
  };

  return {
    source: (chat: ChatParams): TopicSource<DictationTopic> => seatOf(chat).source,
    isActive: () => recording !== null,
    start: (chat: ChatParams, anchor: DictationAnchor) => {
      input.onStart();
      seatOf(chat).start(anchor);
    },
    chooseLanguage: (
      id: string,
      preferred: ReadonlyArray<string>,
      onDevice: ReadonlyArray<string>,
    ) => {
      const choice = chooseDictationLocale(
        { locales: onDevice, onDeviceLocales: onDevice, preferredLanguages: preferred },
        i18n.getSnapshot().selection.locale,
      );
      if (choice.ok) return choice.lang;
      if (recording?.id === id) {
        const { events } = recording;
        events.onError(choice.code);
        events.onEnd();
      }
      return null;
    },
    report: ({ run, event }: DictationEvent) => {
      if (recording?.id !== run) return;
      const { events } = recording;
      switch (event.kind) {
        case "listening":
          return events.onListening();
        case "heard":
          return events.onResult({ text: event.text, isFinal: event.isFinal });
        case "failed":
          return events.onError(event.reason);
        case "ended":
          return events.onEnd();
      }
    },
    end: (chat: ChatParams, how: "finish" | "keep" | "cancel" | "dismiss") => {
      const seat = seatOf(chat);
      const isActive = isDictationActive(seat.controller.getSnapshot().state);
      switch (how) {
        case "finish":
          return seat.controller.finish();
        case "keep":
          if (isActive) seat.keep();
          return;
        case "cancel":
          return seat.controller.cancel();
        case "dismiss":
          return seat.controller.dismissError();
      }
    },
  };
}
