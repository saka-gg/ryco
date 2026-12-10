/**
 * Pi's extension UI requests in Ryco: the dialogs extensions open (`select`, `confirm`, `input`,
 * `editor`) wait for an `extension_ui_response`; the rest (`notify`, `setStatus`, `setWidget`,
 * `setTitle`, `set_editor_text`) need none.
 *
 * A `confirm` from Ryco's own extension (its message carries `PI_APPROVAL_MARKER`) is a tool
 * approval, and its `input` titled `PI_SESSION_TOOLS_MARKER` asks Ryco (not the person) for the
 * session's MCP servers; every other dialog is a question for the person.
 *
 * @module piExtensionUi
 */
import type { ProviderUserInputAnswers, UserInputQuestion } from "@ryco/contracts";

import { PI_APPROVAL_MARKER, PI_SESSION_TOOLS_MARKER } from "./piExtension.ts";
import type { PiRecord } from "./piJsonl.ts";

export const PI_QUESTION_ID = "answer";
const YES = "Yes";
const NO = "No";

export interface PiToolApproval {
  readonly toolName: string;
  readonly toolCallId: string | undefined;
  /** The tool's input as JSON text, cut to `PI_APPROVAL_INPUT_MAX_CHARS`. */
  readonly input: string;
}

export type PiDialogMethod = "select" | "confirm" | "input" | "editor";

export type PiExtensionUiRequest =
  | { readonly _tag: "approval"; readonly id: string; readonly approval: PiToolApproval }
  /** Ryco's extension asking for the session's MCP servers; Ryco answers it itself. */
  | { readonly _tag: "sessionTools"; readonly id: string }
  | {
      readonly _tag: "question";
      readonly id: string;
      readonly method: PiDialogMethod;
      readonly question: UserInputQuestion;
      /** `select`'s options, to check an answer against. */
      readonly options: ReadonlyArray<string>;
    }
  | {
      readonly _tag: "notice";
      readonly level: "info" | "warning";
      readonly message: string;
    }
  /** Display-only requests Ryco has no surface for (status lines, widgets, the editor text). */
  | { readonly _tag: "ignored" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function parseApproval(message: unknown): PiToolApproval | undefined {
  if (typeof message !== "string") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(message);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || parsed.marker !== PI_APPROVAL_MARKER) return undefined;
  const toolName = nonEmpty(parsed.toolName);
  if (toolName === undefined) return undefined;
  return {
    toolName,
    toolCallId: nonEmpty(parsed.toolCallId),
    input: typeof parsed.input === "string" ? parsed.input : "",
  };
}

function dialogQuestion(
  title: string,
  message: string | undefined,
  options: ReadonlyArray<{ readonly label: string; readonly description: string }>,
): UserInputQuestion {
  return {
    id: PI_QUESTION_ID,
    header: "Pi",
    question: message !== undefined ? `${title}\n\n${message}` : title,
    options,
    multiSelect: false,
  };
}

/** What an `extension_ui_request` asks of Ryco, or undefined when it is not one. */
export function parsePiExtensionUiRequest(record: PiRecord): PiExtensionUiRequest | undefined {
  if (record.type !== "extension_ui_request") return undefined;
  const id = nonEmpty(record.id);
  const method = nonEmpty(record.method);
  if (method === undefined) return undefined;
  const title = nonEmpty(record.title) ?? "Pi asks";
  const message = nonEmpty(record.message);
  switch (method) {
    case "confirm": {
      if (id === undefined) return undefined;
      const approval = parseApproval(record.message);
      if (approval !== undefined) return { _tag: "approval", id, approval };
      return {
        _tag: "question",
        id,
        method,
        question: dialogQuestion(title, message, [
          { label: YES, description: "Confirm" },
          { label: NO, description: "Decline" },
        ]),
        options: [YES, NO],
      };
    }
    case "select": {
      if (id === undefined) return undefined;
      const options = Array.isArray(record.options)
        ? [...new Set(record.options.flatMap((option) => nonEmpty(option) ?? []))]
        : [];
      return {
        _tag: "question",
        id,
        method,
        question: dialogQuestion(
          title,
          undefined,
          options.map((option) => ({ label: option, description: option })),
        ),
        options,
      };
    }
    case "input":
    case "editor": {
      if (id === undefined) return undefined;
      if (method === "input" && record.title === PI_SESSION_TOOLS_MARKER)
        return { _tag: "sessionTools", id };
      const hint =
        nonEmpty(record.placeholder) ??
        (method === "editor" ? nonEmpty(record.prefill) : undefined);
      return {
        _tag: "question",
        id,
        method,
        question: dialogQuestion(title, hint, []),
        options: [],
      };
    }
    case "notify": {
      const text = nonEmpty(record.message);
      if (text === undefined) return { _tag: "ignored" };
      return {
        _tag: "notice",
        level:
          record.notifyType === "error" || record.notifyType === "warning" ? "warning" : "info",
        message: text,
      };
    }
    default:
      return { _tag: "ignored" };
  }
}

function answerText(answers: ProviderUserInputAnswers): string | undefined {
  const raw = answers[PI_QUESTION_ID] ?? Object.values(answers)[0];
  if (Array.isArray(raw)) return raw.flatMap((entry) => nonEmpty(entry) ?? [])[0];
  return typeof raw === "string" && raw.trim().length > 0 ? raw : undefined;
}

/** The `extension_ui_response` for a question's answers; no usable answer cancels the dialog. */
export function piQuestionResponse(
  request: Extract<PiExtensionUiRequest, { _tag: "question" }>,
  answers: ProviderUserInputAnswers | undefined,
): PiRecord {
  const cancelled = { type: "extension_ui_response", id: request.id, cancelled: true };
  const text = answers === undefined ? undefined : answerText(answers);
  if (text === undefined) return cancelled;
  switch (request.method) {
    case "confirm": {
      const answer = text.trim().toLowerCase();
      if (answer === YES.toLowerCase())
        return { type: "extension_ui_response", id: request.id, confirmed: true };
      if (answer === NO.toLowerCase())
        return { type: "extension_ui_response", id: request.id, confirmed: false };
      return cancelled;
    }
    case "select": {
      const choice = text.trim();
      return request.options.includes(choice)
        ? { type: "extension_ui_response", id: request.id, value: choice }
        : cancelled;
    }
    case "input":
    case "editor":
      return { type: "extension_ui_response", id: request.id, value: text };
  }
}

/** The `extension_ui_response` for a tool approval. */
export function piApprovalResponse(id: string, approved: boolean): PiRecord {
  return { type: "extension_ui_response", id, confirmed: approved };
}

/** The `extension_ui_response` that cancels a dialog (an interrupted turn, a stopped session). */
export function piCancelResponse(id: string): PiRecord {
  return { type: "extension_ui_response", id, cancelled: true };
}
