import {
  buildSendTurnUploadTokenDispatchAttachment,
  deriveChatFileUploadSendBlock,
  type ChatFileUploadRecord,
  type SendTurnDispatchAttachment,
} from "@ryco/client-runtime/state/composer";
import type { PendingUserInput } from "@ryco/client-runtime/state/session";
import {
  addQuestionDraftAttachments,
  buildPendingUserInputAnswers,
  canAnswerOptionalQuestion,
  clearQuestionDraft,
  optionalAnswerTakesAttachments,
  optionalQuestionCardCopy,
  readQuestionDraft,
  removeQuestionDraftAttachment,
  setPendingUserInputCustomAnswer,
  setQuestionDraftAnswer,
  subscribeQuestionDrafts,
  togglePendingUserInputOptionSelection,
  type OptionalAnswerRoute,
} from "@ryco/client-runtime/state/user-input";
import type { ApprovalRequestId, ApprovalResponseIdentity } from "@ryco/contracts";
import { CheckIcon, PaperclipIcon, XIcon } from "lucide-react";
import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

/**
 * The upload queue an answer's files go through: the composer's own, so a file is uploaded,
 * limited and recovered exactly as one attached to a message.
 */
export interface OptionalQuestionUploads {
  readonly maxBytes: number;
  readonly subscribe: (listener: () => void) => () => void;
  readonly snapshot: () => ReadonlyMap<string, ChatFileUploadRecord>;
  readonly enqueue: (attachmentId: string, file: File) => void;
  readonly release: (attachmentId: string) => void;
  /** The upload's token while it is still usable; null once it must be attached again. */
  readonly usableToken: (attachmentId: string) => string | null;
}

/** How an answer leaves: into the question's running turn, or as a new message after it. */
export interface OptionalQuestionDelivery {
  /** Steers the running turn, or dismisses the question (no answers); rejects when refused. */
  readonly onRespond: (
    requestId: ApprovalRequestId,
    answers: Record<string, unknown>,
    identity?: ApprovalResponseIdentity,
  ) => Promise<void>;
  /** Sends the answer as a new message once the question's turn ended; rejects when refused. */
  readonly onSendAsMessage: (
    input: PendingUserInput,
    answers: Record<string, string | string[]>,
    attachments: readonly SendTurnDispatchAttachment[],
  ) => Promise<void>;
  /** Null when this connection cannot upload files. */
  readonly uploads?: OptionalQuestionUploads | null;
}

const NO_RECORDS: ReadonlyMap<string, ChatFileUploadRecord> = new Map();
const noSubscription = () => () => {};
const noRecords = () => NO_RECORDS;

/** An answer that cannot go out as it is; the message says what to change. */
class AnswerNotReadyError extends Error {}

function formatMegabytes(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
}

function uploadStatusLabel(record: ChatFileUploadRecord | undefined): string {
  switch (record?.status.kind) {
    case "uploaded":
      return "Ready";
    case "failed":
      return "Upload failed";
    case "needsReattach":
    case undefined:
      return "Attach again";
    default:
      return "Uploading…";
  }
}

/** Forgets a question's draft and the uploads it held (it was answered or dismissed). */
export function releaseOptionalQuestionDraft(
  draftKey: string,
  uploads: OptionalQuestionUploads | null | undefined,
): void {
  for (const attachment of clearQuestionDraft(draftKey).attachments)
    uploads?.release(attachment.id);
}

/**
 * One optional question: its options, a written answer, and files where the answer can carry
 * them. The questions scroll within the form, so Send is always in view however long they are.
 */
export function OptionalQuestionForm({
  input,
  draftKey,
  route,
  disabled,
  disabledReason,
  dismissAction,
  onRespond,
  onSendAsMessage,
  uploads = null,
}: OptionalQuestionDelivery & {
  readonly input: PendingUserInput;
  /** Where its draft is kept (`questionDraftKey`), so the draft outlives this form. */
  readonly draftKey: string;
  /** How an answer reaches the agent now (`resolveOptionalAnswerRoute`). */
  readonly route: OptionalAnswerRoute;
  readonly disabled: boolean;
  /** Why answering is unavailable right now, shown while the form is disabled. */
  readonly disabledReason: string | null;
  /** Dismisses this one question, when others wait beside it. */
  readonly dismissAction: ReactNode;
}) {
  const readDraft = () => readQuestionDraft(draftKey);
  const draft = useSyncExternalStore(subscribeQuestionDrafts, readDraft, readDraft);
  const records = useSyncExternalStore(
    uploads?.subscribe ?? noSubscription,
    uploads?.snapshot ?? noRecords,
    uploads?.snapshot ?? noRecords,
  );
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answers = buildPendingUserInputAnswers(input.questions, draft.answers);
  const takesAttachments = uploads !== null && optionalAnswerTakesAttachments(route);
  const uploadBlock =
    draft.attachments.length === 0
      ? null
      : !takesAttachments
        ? "Files can be sent once this turn ends."
        : deriveChatFileUploadSendBlock({
            attachmentIds: draft.attachments.map((attachment) => attachment.id),
            getRecord: (id) => records.get(id) ?? null,
            // Held back while preparing or failed. An expired token is caught when the answer
            // is sent (`usableToken`), which asks to attach the file again.
            nowMs: 0,
          }).blockReason;
  const locked = disabled || sending || !canAnswerOptionalQuestion(input);
  const canSend = !locked && answers !== null && route !== "wait" && uploadBlock === null;
  // One line says what stands between the user and an answer, or where the answer goes.
  const note =
    input.responseState === "uncertain"
      ? "Delivery is unconfirmed. This answer will not be resent automatically."
      : ((disabled ? disabledReason : null) ?? uploadBlock ?? optionalQuestionCardCopy(route).hint);

  const deliver = async (value: Record<string, string | string[]>) => {
    if (route === "steer") {
      await onRespond(input.requestId, value, input.userInputIdentity);
      return;
    }
    const attachments = draft.attachments.map((attachment) => {
      const uploadToken = uploads?.usableToken(attachment.id) ?? null;
      if (uploadToken === null)
        throw new AnswerNotReadyError(`Attach '${attachment.name}' again to send it.`);
      return buildSendTurnUploadTokenDispatchAttachment({ ...attachment, uploadToken });
    });
    await onSendAsMessage(input, value, attachments);
    releaseOptionalQuestionDraft(draftKey, uploads);
  };
  const send = () => {
    if (!canSend || answers === null) return;
    setSending(true);
    setError(null);
    // Promise callbacks rather than try/finally, which the React Compiler cannot lower.
    deliver(answers).then(
      () => setSending(false),
      (cause: unknown) => {
        setError(
          cause instanceof AnswerNotReadyError
            ? cause.message
            : "Could not submit the answer. Check the connection and question status.",
        );
        setSending(false);
      },
    );
  };
  const attach = (files: readonly File[]) => {
    if (!uploads) return;
    const tooLarge = files.find((file) => file.size > uploads.maxBytes);
    if (tooLarge) {
      setError(`'${tooLarge.name}' is larger than the ${formatMegabytes(uploads.maxBytes)} limit.`);
      return;
    }
    setError(null);
    const attached = files.map((file) => ({
      id: crypto.randomUUID(),
      name: file.name || "file",
      mimeType: file.type || "application/octet-stream",
      sizeBytes: file.size,
      file,
    }));
    for (const attachment of attached) uploads.enqueue(attachment.id, attachment.file);
    addQuestionDraftAttachments(
      draftKey,
      attached.map(({ file: _file, ...attachment }) => attachment),
    );
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <fieldset
        disabled={locked}
        className="max-h-[min(20rem,34dvh)] space-y-4 overflow-y-auto overscroll-contain px-3 pt-1 pb-3 disabled:opacity-64"
        data-testid="optional-question-body"
      >
        {input.questions.map((question) => {
          const fieldId = `${input.requestId}-${question.id}`;
          const questionDraft = draft.answers[question.id];
          return (
            <div key={question.id}>
              <label
                htmlFor={fieldId}
                className="block text-sm break-words whitespace-pre-wrap text-foreground"
              >
                {question.question}
              </label>
              {question.options.length > 0 ? (
                <div
                  role="group"
                  aria-label={`Options: ${question.question}`}
                  className="mt-2 flex flex-wrap gap-1.5"
                >
                  {question.options.map((option) => {
                    const selected =
                      questionDraft?.selectedOptionLabels?.includes(option.label) ?? false;
                    return (
                      <button
                        key={option.label}
                        type="button"
                        aria-pressed={selected}
                        className={cn(
                          "inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2.5 py-1 text-left text-[13px] transition-colors",
                          "outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                          selected
                            ? "border-blue-500/40 bg-blue-500/8 text-foreground"
                            : "border-border/70 bg-muted/20 text-foreground/80 hover:bg-muted/50 hover:text-foreground",
                        )}
                        onClick={() =>
                          setQuestionDraftAnswer(
                            draftKey,
                            question.id,
                            togglePendingUserInputOptionSelection(
                              question,
                              readQuestionDraft(draftKey).answers[question.id],
                              option.label,
                            ),
                          )
                        }
                      >
                        {selected ? (
                          <CheckIcon aria-hidden className="size-3.5 shrink-0 text-blue-400" />
                        ) : null}
                        <span className="min-w-0 break-words">{option.label}</span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
              <Input
                nativeInput
                id={fieldId}
                aria-label={`Custom answer: ${question.question}`}
                autoComplete="off"
                placeholder={question.options.length > 0 ? "Or write an answer" : "Write an answer"}
                value={questionDraft?.customAnswer ?? ""}
                onChange={(event) =>
                  setQuestionDraftAnswer(
                    draftKey,
                    question.id,
                    setPendingUserInputCustomAnswer(
                      readQuestionDraft(draftKey).answers[question.id],
                      event.target.value,
                    ),
                  )
                }
                className="mt-2"
              />
            </div>
          );
        })}
        {draft.attachments.length > 0 ? (
          <ul aria-label="Attached files" className="flex flex-wrap gap-1.5">
            {draft.attachments.map((attachment) => (
              <li
                key={attachment.id}
                className="flex max-w-full items-center gap-1.5 rounded-md bg-muted/40 py-0.5 pr-0.5 pl-2 text-xs"
              >
                <span className="min-w-0 truncate">{attachment.name}</span>
                <span className="shrink-0 text-muted-foreground">
                  {uploadStatusLabel(records.get(attachment.id))}
                </span>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={`Remove ${attachment.name}`}
                  onClick={() => {
                    removeQuestionDraftAttachment(draftKey, attachment.id);
                    uploads?.release(attachment.id);
                  }}
                >
                  <XIcon />
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
      </fieldset>
      {error ? (
        <p role="alert" className="px-3 pb-2 text-xs text-destructive-foreground">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1.5 px-3 pb-2.5">
        <p role="status" className="min-w-40 flex-1 text-xs text-muted-foreground">
          {note}
        </p>
        <div className="flex shrink-0 items-center gap-1.5">
          {takesAttachments ? (
            <>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                hidden
                disabled={locked}
                aria-label="Attach files to the answer"
                onChange={(event) => {
                  attach(Array.from(event.target.files ?? []));
                  event.target.value = "";
                }}
              />
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Attach files"
                title="Attach files"
                disabled={locked}
                onClick={() => fileInputRef.current?.click()}
              >
                <PaperclipIcon />
              </Button>
            </>
          ) : null}
          {dismissAction}
          <Button type="submit" size="sm" disabled={!canSend}>
            {sending ? "Sending…" : "Send answer"}
          </Button>
        </div>
      </div>
    </form>
  );
}
