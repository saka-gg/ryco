import type { Translator } from "@ryco/client-runtime/i18n";
import type { mobileTerminalMessages } from "@ryco/client-runtime/i18n/messages/mobileTerminal";

import type { WireTerminalKey, WireTerminalState } from "./contract.ts";
import type { SafeTerminalError } from "./model/terminalErrors.ts";
import {
  MAX_MOBILE_TERMINAL_SESSIONS,
  type TerminalStatusSummary,
} from "./model/terminalSessionModel.ts";
import type { TerminalScreenState } from "./model/terminalScreenModel.ts";

export type TerminalTranslator = Translator<(typeof mobileTerminalMessages)["source"]>;

/** The keys above the keyboard, what a phone keyboard lacks most first. */
export const terminalKeys = (t: TerminalTranslator): ReadonlyArray<WireTerminalKey> =>
  keyNames(t).map((key) => ({ id: key.kind, ...key }));

const keyNames = (t: TerminalTranslator): ReadonlyArray<Omit<WireTerminalKey, "id">> => [
  { kind: "escape", name: t("key.escape") },
  { kind: "tab", name: t("key.tab") },
  { kind: "control", name: t("key.control") },
  { kind: "interrupt", name: t("key.interrupt") },
  { kind: "up", name: t("key.up") },
  { kind: "down", name: t("key.down") },
  { kind: "left", name: t("key.left") },
  { kind: "right", name: t("key.right") },
  { kind: "pipe", name: "|" },
  { kind: "slash", name: "/" },
  { kind: "hyphen", name: "-" },
  { kind: "tilde", name: "~" },
  { kind: "option", name: t("key.option") },
  { kind: "search", name: t("key.search") },
  { kind: "end-of-input", name: t("key.endOfInput") },
  { kind: "suspend", name: t("key.suspend") },
  { kind: "clear-screen", name: t("key.clearScreen") },
  { kind: "home", name: t("key.home") },
  { kind: "end", name: t("key.end") },
  { kind: "page-up", name: t("key.pageUp") },
  { kind: "page-down", name: t("key.pageDown") },
];

export const terminalLabels = (t: TerminalTranslator): WireTerminalState["labels"] => ({
  title: t("title"),
  list: t("list.title"),
  newTerminal: t("list.new"),
  menu: t("action.menu"),
  reload: t("action.reload"),
  clear: t("action.clear"),
  restart: t("action.restart"),
  close: t("action.close"),
  closeAndDelete: t("action.closeAndDelete"),
  copy: t("action.copy"),
  copyAll: t("action.copyAll"),
  copied: t("action.copied"),
  paste: t("action.paste"),
  selectAll: t("action.selectAll"),
  largerText: t("action.largerText"),
  smallerText: t("action.smallerText"),
  showKeyboard: t("action.showKeyboard"),
  hideKeyboard: t("action.hideKeyboard"),
  toEnd: t("action.toEnd"),
  cancel: t("action.cancel"),
  done: t("action.done"),
  dismiss: t("action.dismiss"),
  type: t("action.type"),
  output: t("output.label"),
  noOutput: t("output.empty"),
  newOutput: t("output.newOutput"),
  covered: t("output.covered"),
  input: t("input.label"),
  secretInput: t("input.secret"),
});

export const terminalFailure = (t: TerminalTranslator, { code }: SafeTerminalError) => ({
  title: t(`error.${code}.title`),
  detail: t(`error.${code}.detail`),
});

export const closeQuestion = (t: TerminalTranslator) => ({
  title: t("close.title"),
  message: t("close.message"),
  confirm: t("close.confirm"),
});

export const deleteQuestion = (t: TerminalTranslator) => ({
  title: t("delete.title"),
  message: t("delete.message"),
  confirm: t("delete.confirm"),
});

export const createHint = (t: TerminalTranslator) =>
  t("list.full", { max: MAX_MOBILE_TERMINAL_SESSIONS });

/** One word on a terminal, for the list. */
export function sessionState(
  t: TerminalTranslator,
  session: TerminalStatusSummary & {
    readonly hasRunningSubprocess: boolean;
    readonly waiting: boolean;
  },
) {
  if (session.waiting) return { state: "waiting", stateLabel: t("state.waiting") } as const;
  switch (session.status) {
    case "exited":
      return {
        state: "ended",
        stateLabel:
          session.exitCode === null
            ? t("state.ended")
            : t("state.endedWithCode", { code: `${session.exitCode}` }),
      } as const;
    case "error":
      return { state: "failed", stateLabel: t("state.failed") } as const;
    default:
      if (session.hasRunningSubprocess) {
        return { state: "working", stateLabel: t("state.working") } as const;
      }
      return session.status === "starting"
        ? ({ state: "starting", stateLabel: t("state.starting") } as const)
        : ({ state: "idle", stateLabel: t("state.idle") } as const);
  }
}

/** What stands in place of the output, over it or beside it. */
export function screenTexts(
  t: TerminalTranslator,
  screen: TerminalScreenState,
  {
    machine,
    isOffline,
    exitCode,
  }: {
    readonly machine: string;
    readonly isOffline: boolean;
    readonly exitCode: number | null;
  },
): Pick<WireTerminalState, "placeholder" | "loading" | "notice"> {
  const nothing = { placeholder: null, loading: null, notice: null };
  switch (screen.kind) {
    case "unavailable":
      return {
        ...nothing,
        placeholder: {
          title: t("unavailable.title"),
          detail: t("unavailable.detail"),
          start: null,
        },
      };
    case "empty":
      return {
        ...nothing,
        placeholder: {
          title: t("empty.title"),
          detail: screen.readOnly
            ? t("empty.readOnly")
            : screen.canStart
              ? t("empty.detail")
              : isOffline
                ? t("empty.offline", { machine })
                : t("empty.connecting", { machine }),
          start: screen.canStart ? t("empty.start") : null,
        },
      };
    case "waiting":
      return {
        ...nothing,
        placeholder:
          screen.notice === "Connecting…"
            ? {
                title: t("waiting.connectingTitle", { machine }),
                detail: t("waiting.connectingDetail"),
                start: null,
              }
            : screen.notice === "Offline"
              ? {
                  title: t("waiting.offlineTitle", { machine }),
                  detail: t("waiting.offlineDetail"),
                  start: null,
                }
              : {
                  title: t("waiting.readOnlyTitle"),
                  detail: t("waiting.readOnlyDetail"),
                  start: null,
                },
      };
    case "starting":
    case "renderer-loading":
    case "renderer-failed":
      return { ...nothing, loading: t("loading.starting") };
    case "hydrating":
      return { ...nothing, loading: t("loading.output") };
    case "terminal": {
      const notice = (text: string, restart = false) => ({
        ...nothing,
        notice: { text, restart: restart ? t("action.restart") : null },
      });
      switch (screen.connectionNotice) {
        case "Offline":
          return notice(t("notice.offline", { machine }));
        case "Read-only":
          return notice(t("notice.readOnly"));
        case "Connecting…":
          return notice(t("notice.connecting", { machine }));
        case null:
          if (screen.status === "error") return notice(t("notice.failed"), true);
          if (screen.status !== "exited") return nothing;
          return notice(
            exitCode === null
              ? t("notice.ended")
              : t("notice.endedWithCode", { code: `${exitCode}` }),
            true,
          );
      }
    }
  }
}

const PREVIEW_LINES = 3;
const PREVIEW_LINE_LENGTH = 60;

/**
 * What to ask before a paste; null when it holds no line break, which is what makes a shell run it.
 */
export function pasteQuestion(
  t: TerminalTranslator,
  paste: { readonly text: string; readonly bracketed: boolean; readonly secret: boolean },
) {
  if (!/[\r\n]/u.test(paste.text)) return null;
  const lines = paste.text.replace(/(?:\r\n|\r|\n)$/u, "").split(/\r\n|\r|\n/u);
  const shown = lines.slice(0, PREVIEW_LINES).map((line) => {
    // oxlint-disable-next-line no-control-regex -- what cannot be seen is not shown
    const text = [...line.replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ")];
    return text.length > PREVIEW_LINE_LENGTH
      ? `${text.slice(0, PREVIEW_LINE_LENGTH).join("")}…`
      : text.join("");
  });
  if (lines.length > PREVIEW_LINES) shown.push("…");
  return {
    title: t("paste.title", { count: lines.length }),
    message: [
      paste.bracketed ? t("paste.waits") : t("paste.runs"),
      // Asked for a password, the clipboard probably holds one.
      ...(paste.secret ? [] : ["", ...shown]),
    ].join("\n"),
    confirm: t("paste.confirm"),
  };
}
