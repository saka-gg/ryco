import { implementFeature, type Feature } from "../../bridge/implement.ts";
import type { PhoneCore } from "../../runtime.ts";
import { voiceContract } from "./contract.ts";
import { createDictation } from "./dictation.ts";
import { createReplyReader } from "./reader.ts";
import { streamTicksTopic } from "./streamTicks.ts";

export function voiceFeature(core: PhoneCore): Feature {
  const reader = createReplyReader(core);
  // One audio session: the person who talks does not want to be talked to.
  const dictation = createDictation({ onStart: reader.stop });
  reader.yieldTo(dictation.isActive);

  return implementFeature(voiceContract, {
    topics: {
      reader: () => reader.source,
      dictation: dictation.source,
      streamTicks: (chat) => streamTicksTopic(core, chat, dictation.isActive),
    },
    commands: {
      toggleReading: async ({ messageId, ...chat }) => {
        await reader.toggle(chat, messageId);
        return {};
      },
      pauseReading: () => {
        reader.pause();
        return {};
      },
      resumeReading: () => {
        reader.resume();
        return {};
      },
      stopReading: () => {
        reader.stop();
        return {};
      },
      leaveChat: (chat) => {
        reader.stopInChat(chat);
        dictation.end(chat, "keep");
        return {};
      },
      setReadingRate: ({ rate }) => {
        reader.setRate(rate);
        return {};
      },
      reportUtterance: ({ id, finished }) => {
        reader.utteranceEnded(id, finished);
        return {};
      },
      reportAudio: ({ event }) => {
        switch (event) {
          case "interruption-began":
            reader.audioChanged({ type: "interruptionBegan" });
            break;
          case "interruption-ended":
          case "interruption-ended-resume":
            reader.audioChanged({
              type: "interruptionEnded",
              shouldResume: event === "interruption-ended-resume",
            });
            break;
          case "route-lost":
            reader.audioChanged({ type: "routeLost" });
            break;
        }
        return {};
      },
      startDictation: ({ text, start, end, ...chat }) => {
        dictation.start(chat, { text, start, end });
        return {};
      },
      chooseDictationLanguage: ({ run, keyboard, preferred, onDevice }) => ({
        locale: dictation.chooseLanguage(run, keyboard, preferred, onDevice),
      }),
      reportDictation: (report) => {
        dictation.report(report);
        return {};
      },
      endDictation: ({ how, ...chat }) => {
        dictation.end(chat, how);
        return {};
      },
    },
  });
}
