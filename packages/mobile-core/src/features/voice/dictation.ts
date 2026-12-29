import {
  createDictationController,
  isDictationActive,
  resolveDictationLocale,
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
      // Ryco's own page in Settings has nothing that would help.
      return { text: "dictate.error.language", settings: false } as const;
    case "service-not-allowed":
      return { text: "dictate.error.service", settings: false } as const;
    default:
      return { text: "dictate.error.unknown", settings: false } as const;
  }
}

/** The Chinese keyboards go by their script, and recognizers by their region. */
const withRegion = (language: string) =>
  language.replace(/^zh[-_]Hant$/i, "zh-Hant-TW").replace(/^zh[-_]Hans$/i, "zh-Hans-CN");

/**
 * What to listen for: the language of the keyboard, or without one the first of the person's own
 * that the phone recognizes by itself. Never another one, which would write nonsense: then the
 * person is told instead.
 */
function dictationLanguage(
  keyboard: string | null,
  preferred: ReadonlyArray<string>,
  onDevice: ReadonlyArray<string>,
) {
  // The emoji keyboard and the system's own dictation go by a name too.
  const isLanguage = keyboard !== null && /^[a-z]{2,3}(?:[-_]|$)/i.test(keyboard);
  return resolveDictationLocale((isLanguage ? [keyboard] : preferred).map(withRegion), onDevice);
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
      keyboard: string | null,
      preferred: ReadonlyArray<string>,
      onDevice: ReadonlyArray<string>,
    ) => {
      // Ended while the phone looked for its languages: the microphone stays closed.
      if (recording?.id !== id) return null;
      const locale = dictationLanguage(keyboard, preferred, onDevice);
      if (locale !== null) return locale;
      const { events } = recording;
      events.onError(onDevice.length === 0 ? "service-not-allowed" : "language-not-supported");
      events.onEnd();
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
