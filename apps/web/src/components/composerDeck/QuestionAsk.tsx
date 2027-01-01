// FILE: QuestionAsk.tsx
// Purpose: A question on the deck, whoever asks it: this chat's agent, a chat it started, or one
//          that can wait. Options answer it at once; other words come from the composer.
// Layer: Composer
// Exports: QuestionAsk, ChildAsk, OptionalAsk

import type { PendingUserInput } from "@ryco/client-runtime/state/session";
import {
  addQuestionDraftAttachments,
  buildPendingUserInputAnswers,
  canAnswerOptionalQuestion,
  canDismissOptionalQuestion,
  dismissOptionalQuestions,
  optionalAnswerTakesAttachments,
  optionalQuestionCardCopy,
  questionDraftKey,
  readQuestionDraft,
  removeQuestionDraftAttachment,
  resolveOptionalAnswerRoute,
  setPendingUserInputCustomAnswer,
  setQuestionDraftAnswer,
  subscribeQuestionDrafts,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "@ryco/client-runtime/state/user-input";
import {
  buildSendTurnUploadTokenDispatchAttachment,
  deriveChatFileUploadSendBlock,
  type ChatFileUploadRecord,
} from "@ryco/client-runtime/state/composer";
import type { EnvironmentId, ThreadId } from "@ryco/contracts";
import { isHttpLink } from "@ryco/shared/userInputExchange";
import {
  ExternalLinkIcon,
  GitForkIcon,
  MessageCircleIcon,
  PaperclipIcon,
  XIcon,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { useThreadPendingRequests } from "../../hooks/useThreadPendingRequests";
import { openExternalLink } from "../../lib/openExternalLink";
import {
  releaseOptionalQuestionDraft,
  type OptionalQuestionUploads,
} from "../chat/optionalQuestionAnswer";
import {
  isPendingQuestionResponding,
  pendingQuestionKey,
  usePendingQuestion,
  type PendingQuestionControls,
} from "../chat/usePendingQuestion";
import { ApprovalAsk } from "./ApprovalAsk";
import { useAnswerBy } from "./answerTarget";
import { useAim, type AskPlace } from "./askTarget";
import type { DeckOptionalQuestions } from "./composerDeckContext";
import { Act, Ask, AskTag, DeckButton, IconAct, OptionPill } from "./deckParts";
import { Morph } from "./Morph";

/** A choice is seen before its question moves on. */
const CHOICE_SEEN_MS = 300;

const UNCERTAIN =
  "Answer delivery is unconfirmed. Await provider confirmation or restart the turn; resending could duplicate it.";

export function QuestionAsk(props: {
  readonly place: AskPlace;
  readonly controls: PendingQuestionControls;
  readonly onAnswer: (text: string) => void;
  readonly onPrevious?: (() => void) | undefined;
  readonly icon: ReactNode;
  readonly who: string;
  readonly state: "can wait" | "is waiting";
  /** The answers cannot be sent right now; the note says why. */
  readonly held?: boolean;
  /** What else can be done, after the answers. */
  readonly footer?: ReactNode;
  readonly note?: string | null;
  readonly error?: string | null;
}) {
  const { place, controls } = props;
  const { prompt, isResponding, questionIndex } = controls;
  const { progress, activeQuestion, selectOption } = usePendingQuestion(controls, {
    keys: place.inView,
    advanceAfterMs: CHOICE_SEEN_MS,
  });
  const about = `${pendingQuestionKey(prompt)}:${activeQuestion?.id ?? ""}`;
  const { aimed, aim } = useAim(place, about);
  const held = isResponding || (props.held === true && progress.isLastQuestion);
  useAnswerBy(place.askId, about, held ? null : props.onAnswer);
  if (!activeQuestion) return null;
  const { options } = activeQuestion;
  const multiple = activeQuestion.multiSelect === true;
  const link =
    activeQuestion.link !== undefined && isHttpLink(activeQuestion.link)
      ? activeQuestion.link
      : null;
  const describes = options.some(
    (option) => option.description && option.description !== option.label,
  );
  const count = prompt.questions.length;
  const note = prompt.responseState === "uncertain" ? UNCERTAIN : (props.note ?? null);
  const otherWords = () => aim("text", activeQuestion.question);
  // Given from the composer, and still here: going back to it, or it could not be sent.
  const ownWords = progress.usingCustomAnswer ? progress.customAnswer.trim() : "";
  const sends = multiple || (ownWords !== "" && !isResponding);
  const buttons = sends || questionIndex > 0 || props.footer || note || props.error;
  return (
    <Ask
      kind={props.state === "can wait" ? "optional" : "question"}
      label={activeQuestion.header || "Question"}
      icon={props.icon}
      who={props.who}
      state={props.state}
    >
      {/* The next question of the same request takes this one's place, and is seen to. */}
      <Morph
        shown={activeQuestion.id}
        items={[
          {
            id: activeQuestion.id,
            node: (
              <div className="grid gap-3">
                <div className="deck-title">
                  <span>{activeQuestion.question}</span>
                  {count > 1 ? (
                    <span className="deck-tag tabular-nums">
                      {questionIndex + 1} of {count}
                    </span>
                  ) : null}
                </div>
                {multiple ? <p className="deck-sub">Select one or more options.</p> : null}
                <div className="deck-options" data-column={describes || undefined}>
                  {options.map((option, index) => (
                    <div
                      key={option.label}
                      className="flex min-w-0 max-w-full items-center gap-2.5"
                    >
                      <OptionPill
                        chosen={progress.selectedOptionLabels.includes(option.label)}
                        disabled={isResponding}
                        aria-pressed={
                          multiple || progress.selectedOptionLabels.includes(option.label)
                            ? progress.selectedOptionLabels.includes(option.label)
                            : undefined
                        }
                        shortcut={index < 9 ? index + 1 : undefined}
                        onClick={() => selectOption(activeQuestion, option.label)}
                      >
                        {option.label}
                      </OptionPill>
                      {option.description && option.description !== option.label ? (
                        <span className="min-w-0 text-muted-foreground">{option.description}</span>
                      ) : null}
                    </div>
                  ))}
                  {options.length > 0 || ownWords ? (
                    <OptionPill
                      quiet={!ownWords}
                      chosen={aimed || ownWords !== ""}
                      disabled={isResponding}
                      aria-pressed={aimed || ownWords !== ""}
                      title={ownWords ? "Write something else" : undefined}
                      onClick={otherWords}
                    >
                      {ownWords ? (
                        <span className="line-clamp-3">{ownWords}</span>
                      ) : (
                        "Something else"
                      )}
                    </OptionPill>
                  ) : (
                    <DeckButton
                      look="primary"
                      disabled={isResponding || aimed}
                      onClick={otherWords}
                    >
                      Write an answer
                    </DeckButton>
                  )}
                  {link ? (
                    // Opens only on a press: in the default browser on desktop, a new tab on the web.
                    <DeckButton
                      look="quiet"
                      onClick={() => openExternalLink(link, "Unable to open link")}
                    >
                      <ExternalLinkIcon aria-hidden />
                      Open link
                    </DeckButton>
                  ) : null}
                </div>
              </div>
            ),
          },
        ]}
      />
      {buttons ? (
        <div className="deck-buttons">
          {sends ? (
            <DeckButton
              look="primary"
              disabled={held || !progress.canAdvance}
              onClick={controls.onAdvance}
            >
              {isResponding ? "Sending…" : progress.isLastQuestion ? "Send answer" : "Next"}
            </DeckButton>
          ) : null}
          {questionIndex > 0 && props.onPrevious ? (
            <DeckButton look="quiet" disabled={isResponding} onClick={props.onPrevious}>
              Back
            </DeckButton>
          ) : null}
          {props.footer}
          {note ? <AskTag role="status">{note}</AskTag> : null}
          {props.error ? (
            <AskTag tone="bad" role="alert">
              {props.error}
            </AskTag>
          ) : null}
        </div>
      ) : null}
    </Ask>
  );
}

/* ---- a chat this one started ---- */

function ChildQuestion(props: {
  readonly place: AskPlace;
  readonly input: PendingUserInput;
  readonly responding: boolean;
  readonly who: string;
  readonly error: string | null;
  readonly onRespond: (answers: Record<string, string | string[]>) => void;
}) {
  const { input, onRespond } = props;
  const [answers, setAnswers] = useState<Record<string, PendingUserInputDraftAnswer>>({});
  const [index, setIndex] = useState(0);
  const isResponding = props.responding || isPendingQuestionResponding(input, []);
  const advance = (drafts: Record<string, PendingUserInputDraftAnswer>) => {
    if (index < input.questions.length - 1) {
      setIndex(index + 1);
      return;
    }
    const complete = buildPendingUserInputAnswers(input.questions, drafts);
    if (complete && !isResponding) onRespond(complete);
  };
  return (
    <QuestionAsk
      place={props.place}
      icon={<GitForkIcon aria-hidden />}
      who={props.who}
      state="is waiting"
      error={props.error}
      onPrevious={() => setIndex((current) => Math.max(0, current - 1))}
      onAnswer={(text) => {
        const question = input.questions[index];
        if (!question) return;
        const next = {
          ...answers,
          [question.id]: setPendingUserInputCustomAnswer(answers[question.id], text),
        };
        setAnswers(next);
        advance(next);
      }}
      controls={{
        prompt: input,
        isResponding,
        answers,
        questionIndex: index,
        onToggleOption: (questionId, label) => {
          const question = input.questions.find((entry) => entry.id === questionId);
          if (!question) return;
          setAnswers((current) => ({
            ...current,
            [questionId]: togglePendingUserInputOptionSelection(
              question,
              current[questionId],
              label,
            ),
          }));
        },
        onAdvance: () => advance(answers),
      }}
    />
  );
}

/**
 * What a chat this one started waits for, answered from here. Its detail is held only while it
 * asks; until that has arrived there is nothing to show, and it does not join the line.
 */
export function ChildAsk(props: {
  readonly place: AskPlace;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly onReady: (askId: string, ready: boolean) => void;
}) {
  const { environmentId, threadId, onReady, place } = props;
  const { askId } = place;
  const { approvals, inputs, actions, error, canRespond } = useThreadPendingRequests({
    environmentId,
    threadId,
    waiting: true,
  });
  const input = inputs[0];
  const approval = approvals[0];
  const ready = input !== undefined || approval !== undefined;
  useEffect(() => onReady(askId, ready), [askId, onReady, ready]);
  useEffect(() => () => onReady(askId, false), [askId, onReady]);
  if (input) {
    return (
      <ChildQuestion
        key={input.userInputIdentity?.requestEventId ?? input.requestId}
        place={place}
        input={input}
        who={props.title}
        error={error}
        responding={!canRespond || actions.respondingUserInputRequestIds.includes(input.requestId)}
        onRespond={(answers) =>
          void actions.respondToUserInput(input.requestId, answers, input.userInputIdentity)
        }
      />
    );
  }
  if (approval) {
    return (
      <ApprovalAsk
        key={approval.requestId}
        place={place}
        environmentId={environmentId}
        approval={approval}
        responding={actions.respondingRequestIds.includes(approval.requestId)}
        onRespond={actions.respondToApproval}
        canRedirect={false}
        icon={<GitForkIcon aria-hidden />}
        who={props.title}
        error={error}
      />
    );
  }
  return null;
}

/* ---- one that can wait ---- */

const NO_RECORDS: ReadonlyMap<string, ChatFileUploadRecord> = new Map();
const noSubscription = () => () => {};
const noRecords = () => NO_RECORDS;

/** An answer that cannot go out as it is; the message says what to change. */
class AnswerNotReadyError extends Error {}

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

function AnswerFiles(props: {
  readonly draftKey: string;
  readonly uploads: OptionalQuestionUploads;
  readonly disabled: boolean;
  readonly onError: (message: string | null) => void;
}) {
  const { draftKey, uploads } = props;
  const picker = useRef<HTMLInputElement>(null);
  const attach = (files: readonly File[]) => {
    const tooLarge = files.find((file) => file.size > uploads.maxBytes);
    if (tooLarge) {
      const limit = Math.max(1, Math.round(uploads.maxBytes / (1024 * 1024)));
      props.onError(`'${tooLarge.name}' is larger than the ${limit} MB limit.`);
      return;
    }
    props.onError(null);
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
    <>
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        disabled={props.disabled}
        aria-label="Attach files to the answer"
        onChange={(event) => {
          attach(Array.from(event.target.files ?? []));
          event.target.value = "";
        }}
      />
      <IconAct
        label="Attach files"
        disabled={props.disabled}
        onClick={() => picker.current?.click()}
      >
        <PaperclipIcon aria-hidden />
      </IconAct>
    </>
  );
}

/**
 * A question the agent went on without. It outlives its turn, so an answer goes into the running
 * turn or starts the next one.
 */
export function OptionalAsk(props: {
  readonly place: AskPlace;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly input: PendingUserInput;
  readonly questions: DeckOptionalQuestions;
}) {
  const { input, questions } = props;
  const { onRespond, onSendAsMessage, disabledReason } = questions;
  const uploads = questions.uploads ?? null;
  const keyOf = (target: PendingUserInput) =>
    questionDraftKey({
      environmentId: props.environmentId,
      threadId: props.threadId,
      requestId: target.requestId,
      userInputIdentity: target.userInputIdentity,
    });
  const draftKey = keyOf(input);
  const readDraft = useCallback(() => readQuestionDraft(draftKey), [draftKey]);
  const draft = useSyncExternalStore(subscribeQuestionDrafts, readDraft, readDraft);
  const records = useSyncExternalStore(
    uploads?.subscribe ?? noSubscription,
    uploads?.snapshot ?? noRecords,
    uploads?.snapshot ?? noRecords,
  );
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState<"send" | "dismiss" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const route = resolveOptionalAnswerRoute({ userInput: input, session: questions.session });
  const takesFiles = uploads !== null && optionalAnswerTakesAttachments(route);
  const uploadBlock =
    draft.attachments.length === 0
      ? null
      : !takesFiles
        ? "Files can be sent once this turn ends."
        : deriveChatFileUploadSendBlock({
            attachmentIds: draft.attachments.map((attachment) => attachment.id),
            getRecord: (id) => records.get(id) ?? null,
            // Held back while preparing or failed. An expired token is caught when the answer
            // is sent (`usableToken`), which asks to attach the file again.
            nowMs: 0,
          }).blockReason;
  const locked = disabledReason !== null || busy !== null || !canAnswerOptionalQuestion(input);
  const held = locked || route === "wait" || uploadBlock !== null;
  const complete = buildPendingUserInputAnswers(input.questions, draft.answers);

  const deliver = async (answers: Record<string, string | string[]>) => {
    if (route === "steer") {
      await onRespond(input.requestId, answers, input.userInputIdentity);
      return;
    }
    const attachments = draft.attachments.map((attachment) => {
      const uploadToken = uploads?.usableToken(attachment.id) ?? null;
      if (uploadToken === null)
        throw new AnswerNotReadyError(`Attach '${attachment.name}' again to send it.`);
      return buildSendTurnUploadTokenDispatchAttachment({ ...attachment, uploadToken });
    });
    await onSendAsMessage(input, answers, attachments);
    releaseOptionalQuestionDraft(draftKey, uploads);
  };
  /** Goes on to the next question, or sends what the draft holds now. */
  const advance = () => {
    if (index < input.questions.length - 1) {
      setIndex(index + 1);
      return;
    }
    const answers = buildPendingUserInputAnswers(
      input.questions,
      readQuestionDraft(draftKey).answers,
    );
    if (held || answers === null) return;
    setBusy("send");
    setError(null);
    // Promise callbacks rather than try/finally, which the React Compiler cannot lower.
    deliver(answers).then(
      () => setBusy(null),
      (cause: unknown) => {
        setError(
          cause instanceof AnswerNotReadyError
            ? cause.message
            : "Could not submit the answer. Check the connection and question status.",
        );
        setBusy(null);
      },
    );
  };
  const dismissable = (targets: ReadonlyArray<PendingUserInput>) =>
    disabledReason === null && busy === null && targets.some(canDismissOptionalQuestion);
  const dismiss = (targets: ReadonlyArray<PendingUserInput>) => {
    if (!dismissable(targets)) return;
    setBusy("dismiss");
    setError(null);
    void dismissOptionalQuestions(targets, (target) =>
      onRespond(target.requestId, {}, target.userInputIdentity),
    ).then(({ dismissed, refused }) => {
      for (const target of dismissed) releaseOptionalQuestionDraft(keyOf(target), uploads);
      if (refused > 0) {
        setError(
          refused === 1
            ? "Could not dismiss the question. Check the connection and try again."
            : `Could not dismiss ${refused} questions. Check the connection and try again.`,
        );
      }
      setBusy(null);
    });
  };
  const note =
    input.responseState === "uncertain"
      ? "Delivery is unconfirmed. This answer will not be resent automatically."
      : (disabledReason ?? uploadBlock ?? optionalQuestionCardCopy(route).hint);
  // Ready, but something held it back when it was chosen: the way to send it after all. Several
  // choices and own words have theirs already.
  const current = input.questions[index];
  const waitsToSend =
    complete !== null &&
    index === input.questions.length - 1 &&
    current?.multiSelect !== true &&
    !(current && draft.answers[current.id]?.customAnswer?.trim());
  return (
    <QuestionAsk
      place={props.place}
      icon={<MessageCircleIcon aria-hidden />}
      who="This chat"
      state="can wait"
      held={held}
      note={note}
      error={error}
      onPrevious={() => setIndex((current) => Math.max(0, current - 1))}
      onAnswer={(text) => {
        const question = input.questions[index];
        if (!question) return;
        setQuestionDraftAnswer(
          draftKey,
          question.id,
          setPendingUserInputCustomAnswer(readQuestionDraft(draftKey).answers[question.id], text),
        );
        advance();
      }}
      controls={{
        prompt: input,
        isResponding: locked,
        answers: draft.answers,
        questionIndex: index,
        onToggleOption: (questionId, label) => {
          const question = input.questions.find((entry) => entry.id === questionId);
          if (!question) return;
          setQuestionDraftAnswer(
            draftKey,
            questionId,
            togglePendingUserInputOptionSelection(
              question,
              readQuestionDraft(draftKey).answers[questionId],
              label,
            ),
          );
        },
        onAdvance: advance,
      }}
      footer={
        <>
          {waitsToSend ? (
            <DeckButton look="primary" disabled={held} onClick={advance}>
              {busy === "send" ? "Sending…" : "Send answer"}
            </DeckButton>
          ) : null}
          <DeckButton
            look="quiet"
            disabled={!dismissable([input])}
            onClick={() => dismiss([input])}
          >
            Dismiss
          </DeckButton>
          {questions.inputs.length > 1 ? (
            <DeckButton
              look="quiet"
              disabled={!dismissable(questions.inputs)}
              onClick={() => dismiss(questions.inputs)}
            >
              Dismiss all
            </DeckButton>
          ) : null}
          {takesFiles && uploads ? (
            <AnswerFiles
              draftKey={draftKey}
              uploads={uploads}
              disabled={locked}
              onError={setError}
            />
          ) : null}
          {draft.attachments.map((attachment) => (
            <Act
              key={attachment.id}
              aria-label={`Remove ${attachment.name}`}
              onClick={() => {
                removeQuestionDraftAttachment(draftKey, attachment.id);
                uploads?.release(attachment.id);
              }}
            >
              <span className="trunc max-w-40">{attachment.name}</span>
              {uploadStatusLabel(records.get(attachment.id))}
              <XIcon aria-hidden />
            </Act>
          ))}
        </>
      }
    />
  );
}
