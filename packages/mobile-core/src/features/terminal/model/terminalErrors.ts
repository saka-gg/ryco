export interface SafeTerminalError {
  /** Which failure it is, for a client with texts of its own. */
  readonly code: "workspace" | "history" | "session" | "ended" | "input" | "paste" | "unknown";
  readonly title: string;
  readonly detail: string;
}

function errorTag(error: unknown): string | null {
  if (!error || typeof error !== "object" || !("_tag" in error)) return null;
  return typeof error._tag === "string" ? error._tag : null;
}

/**
 * Fixed copy for a terminal RPC failure. Contract errors can carry the
 * workspace path, thread and terminal ids or a server defect, so no field of
 * the error itself is ever shown.
 */
export function safeTerminalError(error: unknown): SafeTerminalError {
  switch (errorTag(error)) {
    case "TerminalCwdError":
      return {
        code: "workspace",
        title: "Workspace unavailable",
        detail: "The terminal workspace could not be opened. Refresh the task and try again.",
      };
    case "TerminalHistoryError":
      return {
        code: "history",
        title: "Terminal history unavailable",
        detail: "The process may still be running. Reload the terminal view to try again.",
      };
    case "TerminalSessionLookupError":
      return {
        code: "session",
        title: "Terminal session unavailable",
        detail: "Refresh the terminal sessions before trying that action again.",
      };
    case "TerminalNotRunningError":
      return {
        code: "ended",
        title: "Terminal has exited",
        detail: "Restart this terminal to send more input.",
      };
    case "TerminalInputRejectedError":
    case "TerminalBusyError":
      return {
        code: "input",
        title: "Input not sent",
        detail: "The machine did not accept this input. Nothing was sent.",
      };
    default:
      return {
        code: "unknown",
        title: "Terminal unavailable",
        detail: "Reload the terminal view and try again.",
      };
  }
}

export const TERMINAL_PASTE_UNAVAILABLE: SafeTerminalError = {
  code: "unknown",
  title: "Paste unavailable",
  detail: "Clipboard text could not be pasted.",
};

export const TERMINAL_COPY_UNAVAILABLE: SafeTerminalError = {
  code: "unknown",
  title: "Copy unavailable",
  detail: "The selected terminal text could not be copied.",
};

export const TERMINAL_PASTE_INTERRUPTED: SafeTerminalError = {
  code: "paste",
  title: "Paste stopped",
  detail: "The terminal changed before the whole paste was sent.",
};
