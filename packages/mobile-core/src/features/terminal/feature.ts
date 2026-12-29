import { i18n } from "@ryco/client-runtime/i18n";
import { mobileTerminalMessages } from "@ryco/client-runtime/i18n/messages/mobileTerminal";
import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";

import { implementFeature, type Feature } from "../../bridge/implement.ts";
import type { PhoneCore } from "../../runtime.ts";
import { normalizeTerminalFontSize } from "../settings/model/terminalPreferences.ts";
import { terminalContract } from "./contract.ts";
import { chunkTerminalInput } from "./model/terminalInput.ts";
import { parseTerminalRouteParams } from "./model/terminalRouteParams.ts";
import { terminalScreenTopic, type OpenTerminal, type OpenTerminals } from "./screen.ts";
import { pasteQuestion } from "./texts.ts";

/** The shells of a chat's folder on its machine. */
export function terminalFeature(core: PhoneCore): Feature {
  const open: OpenTerminals = { sessions: new Map(), wanted: new Map(), handedOver: new Map() };
  /** Runs on the session's screen; one that is gone meanwhile has nothing left to do. */
  const on = ({ session }: { readonly session: string }, act: (terminal: OpenTerminal) => void) => {
    const terminal = open.sessions.get(session);
    if (terminal !== undefined) act(terminal);
    return {};
  };

  return implementFeature(terminalContract, {
    topics: { screen: (params) => terminalScreenTopic(core, open, params) },
    commands: {
      show: (payload) => {
        const target = parseTerminalRouteParams(payload);
        if (target?.terminalId != null) {
          const thread = scopeThreadRef(target.environmentId, target.threadId);
          open.wanted.set(scopedThreadKey(thread), target.terminalId);
          for (const { showWanted } of open.sessions.values()) showWanted();
        }
        return {};
      },
      resize: (payload) => on(payload, ({ resize }) => resize(payload.columns, payload.rows)),
      progress: (payload) => on(payload, ({ feed }) => feed.progress(payload.number)),
      type: (payload) =>
        on(payload, ({ controller }) => {
          for (const data of chunkTerminalInput(payload.data)) {
            controller.type(payload.terminalId, data);
          }
        }),
      paste: ({ session, terminalId, text, bracketed, confirmed }) => {
        const terminal = open.sessions.get(session);
        if (
          terminal === undefined ||
          terminal.controller.getSnapshot().activeTerminalId !== terminalId
        ) {
          return { question: null };
        }
        const question = confirmed
          ? null
          : pasteQuestion(i18n.translator(i18n.getSnapshot(), mobileTerminalMessages), {
              text,
              bracketed,
              secret: terminal.feed.asksForSecret(terminalId),
            });
        if (question === null) void terminal.controller.pasteText(text, bracketed);
        return { question };
      },
      start: (payload) => on(payload, ({ controller }) => controller.startTerminal()),
      create: (payload) => on(payload, ({ controller }) => void controller.createTerminal()),
      reload: (payload) =>
        on(payload, ({ controller }) => {
          controller.dismissError();
          controller.refresh();
        }),
      clear: (payload) => on(payload, ({ controller }) => void controller.clear()),
      restart: (payload) => on(payload, ({ controller }) => void controller.restart()),
      close: (payload) =>
        on(
          payload,
          ({ controller }) => void controller.close(payload.deleteOutput, payload.terminalId),
        ),
      dismissFailure: (payload) => on(payload, ({ controller }) => controller.dismissError()),
      setFontSize: ({ size }) => {
        core.preferences.updatePreferences({
          terminalFontSize: size === null ? null : normalizeTerminalFontSize(size),
        });
        return {};
      },
    },
  });
}
