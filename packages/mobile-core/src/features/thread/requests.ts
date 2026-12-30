import {
  agentControlCardDecisions,
  buildAgentControlProposalCardModel,
  selectAgentControlProposalsForThread,
  useAgentControlStore,
} from "@ryco/client-runtime/state/agentControl";
import {
  APPROVAL_REASON_LABEL,
  pendingApprovalOriginLabel,
  pendingApprovalReason,
  type PendingApproval,
  type PendingUserInput,
} from "@ryco/client-runtime/state/session";
import {
  buildPendingUserInputAnswers,
  questionDraftKey,
  readQuestionDraft,
  resolveOptionalAnswerRoute,
  subscribeQuestionDrafts,
} from "@ryco/client-runtime/state/user-input";
import {
  SECRET_REQUEST_FIELD_PLACEHOLDER,
  secretRequestPrivacyNote,
} from "@ryco/client-runtime/secretRequests";
import {
  USER_ACTION_DECLINE_LABEL,
  USER_ACTION_DONE_LABEL,
  USER_ACTION_OPEN_TAB_LABEL,
  USER_ACTION_REMOTE_VIEW_HINT,
  USER_ACTION_SHOW_LABEL,
  userActionContinueElsewhereHint,
  userActionDoneHint,
  userActionRequestLabel,
} from "@ryco/client-runtime/userActionRequests";
import type { AgentControlProposalView } from "@ryco/contracts";
import { displayProjectPath } from "@ryco/shared/projectPaths";
import { USER_ACTION_HINT_INTERNATIONAL_NOTE } from "@ryco/shared/userActionHints";

import type { TopicSource, TopicValue } from "../../bridge/implement.ts";
import { every, subscribeAll } from "../../bridge/source.ts";
import { projectToolsText } from "../../i18n/projectTools.ts";
import { createAlertExcerpt } from "../notifications/alertExcerpt.ts";
import { NO_ALERT_EXCERPT_PROMPTS } from "../notifications/model/alertExcerpts.ts";
import { APPROVAL_KIND_LABEL, isDetailCut } from "../notifications/model/approvalAlert.ts";
import type {
  threadContract,
  ThreadParams,
  WireApproval,
  WireProposal,
  WireQuestion,
  WireSecretRequest,
  WireUserAction,
} from "./contract.ts";
import { pendingUserInputCardView } from "./model/pendingUserInputCardModel.ts";
import {
  mobileSecretRequestCards,
  type MobileSecretRequestCards,
} from "./model/secretRequestCardModel.ts";
import { floatingThreadAttention } from "./model/threadDetailModel.ts";
import { createThreadTimelineBuilder } from "./model/threadTimelineModel.ts";
import {
  mobileUserActionRequestCards,
  USER_ACTION_EXPIRY_RECHECK_MS,
  userActionOpenTabRoute,
  type MobileUserActionRequestCards,
} from "./model/userActionRequestCardModel.ts";
import { createThreadReader, type ThreadReader, type ThreadView } from "./reader.ts";
import { requestKey, type PendingAnswer, type ThreadServices } from "./services.ts";

type RequestsTopic = (typeof threadContract)["topics"]["requests"];

const APPROVAL_WAITING = "Decision submitted. Waiting for provider settlement.";
const DETAIL_CUT =
  "Your machine sent only the start of this. Read all of it there before you allow it.";
const QUESTION_UNCERTAIN =
  "Answer delivery is unconfirmed. Await provider confirmation or restart the turn; resending could duplicate it.";
const DESTRUCTIVE_WARNING = "Destructive Ryco record removal · workspace files retained";

const IDLE: PendingAnswer = { sending: null, error: null };

/** A provider may use a request id again: the event that asked tells the requests apart. */
export const approvalIdOf = (
  approval: Pick<PendingApproval, "requestId" | "approvalIdentity">,
): string => approval.approvalIdentity?.requestEventId ?? approval.requestId;
export const questionIdOf = (userInput: PendingUserInput) =>
  userInput.userInputIdentity?.requestEventId ?? userInput.requestId;

/** The machine takes a decision on this approval now. */
export const approvalAnswerable = (view: ThreadView, approval: PendingApproval) =>
  !view.promptsDisabled &&
  (approval.responseState === undefined || approval.responseState === "retryable");

/** The answer given to this delivery attempt: once the machine asks again, it is spent. */
export function currentAnswer(
  approval: PendingApproval,
  pending: PendingAnswer | undefined,
): PendingAnswer {
  if (pending === undefined) return IDLE;
  const askedAgain =
    approval.responseState === "retryable" && approval.responseAttemptId !== pending.attemptId;
  return askedAgain ? { ...pending, sending: null } : pending;
}

function wireApproval(
  approval: PendingApproval,
  view: ThreadView,
  pending: PendingAnswer | undefined,
): WireApproval {
  const { sending, error } = currentAnswer(approval, pending);
  const waiting = approval.responseState === "submitting" || approval.responseState === "uncertain";
  return {
    id: approvalIdOf(approval),
    title: "Approval needed",
    kindLabel: APPROVAL_KIND_LABEL[approval.requestKind],
    originLabel: pendingApprovalOriginLabel(approval),
    detail: approval.detail ?? null,
    reasonLabel: APPROVAL_REASON_LABEL,
    reason: pendingApprovalReason(approval),
    canAnswer: sending === null && approvalAnswerable(view, approval),
    allowLabel: "Allow",
    denyLabel: "Deny",
    chosenLabel: sending,
    note:
      sending === null && waiting
        ? APPROVAL_WAITING
        : isDetailCut(approval.detail)
          ? DETAIL_CUT
          : null,
    error,
  };
}

/** One question with the reader's draft, and how its answer would reach the agent. */
export function questionCard(
  reader: ThreadReader,
  view: ThreadView,
  userInput: PendingUserInput,
  submitting: boolean,
) {
  const { environmentId, threadId } = reader;
  const draftKey = questionDraftKey({
    environmentId,
    threadId,
    requestId: userInput.requestId,
    userInputIdentity: userInput.userInputIdentity,
  });
  const draft = readQuestionDraft(draftKey).answers;
  const answers = buildPendingUserInputAnswers(userInput.questions, draft);
  const route = resolveOptionalAnswerRoute({ userInput, session: view.thread?.session });
  const card = pendingUserInputCardView({
    userInput,
    route,
    answers,
    disabled: view.promptsDisabled,
    submitting,
  });
  return { draftKey, draft, answers, route, card };
}

function wireQuestion(
  reader: ThreadReader,
  view: ThreadView,
  userInput: PendingUserInput,
  pending: PendingAnswer = IDLE,
): WireQuestion {
  const submitting = pending.sending !== null;
  const { draft, card } = questionCard(reader, view, userInput, submitting);
  return {
    id: questionIdOf(userInput),
    title: card.title,
    hint: card.hint,
    fields: userInput.questions.map((question) => {
      const answer = draft[question.id];
      return {
        id: question.id,
        header: question.header,
        question: question.question,
        multiSelect: question.multiSelect === true,
        options: question.options.map(({ label, description }) => ({
          label,
          description,
          selected: answer?.selectedOptionLabels?.includes(label) === true,
        })),
        customAnswer: userInput.nonBlocking ? (answer?.customAnswer ?? "") : null,
        customPlaceholder: "Write an answer",
        link: question.link ?? null,
      };
    }),
    editable: card.editable,
    canSubmit: card.canSubmit,
    submitting,
    canDismiss: card.canDismiss,
    note: userInput.responseState === "uncertain" ? QUESTION_UNCERTAIN : null,
    error: pending.error,
  };
}

/** The unanswered secret requests, and whether this phone may answer them. */
export const secretCards = (view: ThreadView): MobileSecretRequestCards =>
  mobileSecretRequestCards({
    activities: view.thread?.activities,
    nowMs: Date.now(),
    nodeSupports: view.config?.environment.capabilities.secretRequests === true,
    role: view.environment?.role,
    mutationReady: view.mutationReady,
    promptsDisabled: view.promptsDisabled,
  });

export const userActionCards = (view: ThreadView): MobileUserActionRequestCards =>
  mobileUserActionRequestCards({
    activities: view.thread?.activities,
    nowMs: Date.now(),
    nodeSupports: view.config?.environment.capabilities.userActionRequests === true,
    role: view.environment?.role,
    mutationReady: view.mutationReady,
    promptsDisabled: view.promptsDisabled,
  });

function wireSecret(
  request: MobileSecretRequestCards["requests"][number],
  access: MobileSecretRequestCards["access"],
  pending: PendingAnswer = IDLE,
): WireSecretRequest {
  const outcome = pending.outcome ?? null;
  return {
    id: request.requestId,
    title: "Secret requested",
    heading: `The agent asks for ${request.key}`,
    purpose: request.purpose,
    destination: `Saved to ${request.file} in this thread's checkout.`,
    placeholder: SECRET_REQUEST_FIELD_PLACEHOLDER,
    privacyNote: secretRequestPrivacyNote(request.file),
    canAnswer: access.canAnswer && pending.sending === null && outcome === null,
    disabledReason: outcome === null ? access.reason : null,
    sending: pending.sending !== null,
    outcome,
    error: pending.error,
  };
}

function wireUserAction(
  reader: ThreadReader,
  request: MobileUserActionRequestCards["requests"][number],
  { access, hints }: MobileUserActionRequestCards,
  pending: PendingAnswer = IDLE,
): WireUserAction {
  const hint = hints.get(request.requestId);
  const outcome = pending.outcome ?? null;
  const openTab = userActionOpenTabRoute({
    ...reader.ref,
    request,
    canAnswer: access.canAnswer,
  });
  const terminalId = request.surface === "terminal" ? request.target : null;
  return {
    id: request.requestId,
    surface: request.surface,
    title: userActionRequestLabel(request),
    message: request.message,
    codes: hint?.codes ?? [],
    links: (hint?.links ?? []).map(({ url, host, international }) => ({
      url,
      host,
      warning: international ? USER_ACTION_HINT_INTERNATIONAL_NOTE : null,
    })),
    openTab: openTab && { tabId: openTab.params.tabId, label: USER_ACTION_OPEN_TAB_LABEL },
    show: terminalId === null ? null : { label: USER_ACTION_SHOW_LABEL, terminalId },
    hints: [
      openTab !== null
        ? USER_ACTION_REMOTE_VIEW_HINT
        : terminalId === null
          ? userActionContinueElsewhereHint(request.surface)
          : userActionDoneHint(request.surface),
    ],
    doneLabel: USER_ACTION_DONE_LABEL,
    declineLabel: USER_ACTION_DECLINE_LABEL,
    canAnswer: access.canAnswer && pending.sending === null && outcome === null,
    disabledReason: outcome === null ? access.reason : null,
    sendingLabel: pending.sending,
    outcome,
    error: pending.error,
  };
}

export const agentControlEnabled = (view: ThreadView) =>
  view.config?.settings.agentControl.enabled === true;

/** A decision needs the machine, not the chat's own window: the queue has its own stream. */
export const proposalsAnswerable = (view: ThreadView) =>
  view.mayDecideProposals && !view.cached.promptsDisabled;

/** The decisions that wait on the reader; finished ones are history. */
export function pendingProposals(
  reader: ThreadReader,
  view: ThreadView,
): ReadonlyArray<AgentControlProposalView> {
  const queue = useAgentControlStore.getState().queueByEnvironmentId[reader.environmentId];
  return queue === undefined || !agentControlEnabled(view)
    ? []
    : selectAgentControlProposalsForThread(queue, reader.threadId).filter(
        ({ status }) => status === "pending-user-approval",
      );
}

/** A project copy is approved, and run, here when this phone may write to its target. */
export function proposalDecisions(services: ThreadServices, proposal: AgentControlProposalView) {
  const model = buildAgentControlProposalCardModel(proposal);
  const executor = model.requiresClientExecutor ? services.core.copies.executor.read() : null;
  return {
    model,
    executor,
    decisions: agentControlCardDecisions(model, executor?.canExecute ?? null),
  };
}

/** Where approving puts the copy, resolved on its target before Approve. */
function copyPreview(
  { model, executor, decisions }: ReturnType<typeof proposalDecisions>,
  proposal: AgentControlProposalView,
): WireProposal["copyPreview"] {
  if (executor?.previews === undefined || !model.isPending || !decisions.canApprove) return null;
  const t = projectToolsText();
  const state = executor.previews.read(proposal.proposalId);
  if (state === null || state.status === "loading") {
    return { title: t("copy.preview.checking"), path: null, tag: null, lines: [], problem: null };
  }
  const { targetLabel, destination, sends, followUpModel, problem } = state.preview;
  return {
    title: t("copy.preview.on", { machine: targetLabel }),
    path: destination && displayProjectPath(destination.path),
    tag: destination?.tag ?? null,
    lines: [
      ...(destination?.note ? [destination.note] : []),
      ...(sends ? [t("copy.preview.sends", { what: sends })] : []),
      ...(followUpModel ? [t("copy.preview.agent", { model: followUpModel })] : []),
    ],
    problem,
  };
}

/** Asks the target of each project copy that can be approved here where it would go. */
function followCopyPreviews(services: ThreadServices, reader: ThreadReader, onChange: () => void) {
  const { executor } = services.core.copies;
  let stop: (() => void) | null = null;
  const load = () => {
    const wanted = pendingProposals(reader, reader.read()).filter((proposal) => {
      const { model, decisions } = proposalDecisions(services, proposal);
      return model.requiresClientExecutor && decisions.canApprove;
    });
    if (wanted.length === 0) return;
    const previews = executor.read().previews;
    stop ??= subscribeAll([executor.subscribe, ...(previews ? [previews.subscribe] : [])], () => {
      load();
      onChange();
    });
    for (const proposal of wanted) {
      // Dropped ones are resolved again, such as after the machine came back.
      if (previews?.read(proposal.proposalId) === null) {
        previews.load({ environmentId: reader.environmentId, proposal });
      }
    }
  };
  return { load, stop: () => stop?.() };
}

function wireProposal(
  services: ThreadServices,
  proposal: AgentControlProposalView,
  view: ThreadView,
  pending: PendingAnswer = IDLE,
): WireProposal {
  const decided = proposalDecisions(services, proposal);
  const { model, decisions } = decided;
  const open = model.isPending && proposalsAnswerable(view) && pending.sending === null;
  return {
    id: proposal.proposalId,
    title: `Agent Control · ${model.statusLabel}`,
    tone: model.statusTone,
    heading: `${model.actionLabel} · ${model.targetLabel}`,
    destructive: model.isDestructive,
    warning: model.isDestructive ? DESTRUCTIVE_WARNING : model.warningLabel,
    origin: [model.originLabel, model.runtimeLabel].filter((part) => part !== null).join(" · "),
    summary: model.summary,
    facts: model.keyFacts.map(({ label, value, format }) => ({ label, value, format })),
    details: model.detailSections.map(({ heading, lines }) => ({ heading, lines: [...lines] })),
    copyPreview: copyPreview(decided, proposal),
    canApprove: open && decisions.canApprove,
    approveUnavailableLabel: decisions.approveUnavailableLabel,
    canReject: open,
    sending: pending.sending !== null,
    error: pending.error,
  };
}

/** Cards from an alert are shown, not answered: only the machine says what still waits. */
const FROM_ALERT = "From the notification. You can answer once Ryco reaches this machine.";

const alertApproval = (approval: PendingApproval, view: ThreadView): WireApproval => ({
  ...wireApproval(approval, view, undefined),
  canAnswer: false,
  note: FROM_ALERT,
});

const alertQuestion = (
  reader: ThreadReader,
  view: ThreadView,
  userInput: PendingUserInput,
): WireQuestion => ({
  ...wireQuestion(reader, view, userInput),
  editable: false,
  canSubmit: false,
  canDismiss: false,
  note: FROM_ALERT,
});

export function requestsTopic(
  services: ThreadServices,
  params: ThreadParams,
): TopicSource<RequestsTopic> {
  const reader = createThreadReader(services, params);
  const { environmentId, threadId } = reader;
  const buildTimeline = createThreadTimelineBuilder();
  let excerpt: ReturnType<typeof createAlertExcerpt> | null = null;
  /** What the alert asked and a saved copy of the chat does not show. */
  const fromAlert = (known: {
    readonly approvals: ReadonlyArray<PendingApproval>;
    readonly questions: ReadonlyArray<PendingUserInput>;
  }) => {
    const prompts = excerpt?.read() ?? NO_ALERT_EXCERPT_PROMPTS;
    const isNew =
      (requests: ReadonlyArray<{ readonly requestId: string }>) =>
      ({ requestId }: { readonly requestId: string }) =>
        !requests.some((request) => request.requestId === requestId);
    return {
      approvals: prompts.approvals.filter(isNew(known.approvals)),
      questions: prompts.userInputs.filter(isNew(known.questions)),
    };
  };
  const answerOf = (kind: Parameters<typeof requestKey>[2], id: string) =>
    services.overlays.answers.get(requestKey(environmentId, threadId, kind, id));

  return {
    read: (): TopicValue<RequestsTopic> => {
      const view = reader.read();
      const model = buildTimeline(view.chrome)?.viewModel;
      const approvals = model?.pendingApprovals ?? [];
      const questions = [...(model?.pendingUserInputs ?? []), ...(model?.optionalUserInputs ?? [])];
      const alerted = fromAlert({ approvals, questions });
      const secrets = secretCards(view);
      const userActions = userActionCards(view);
      const proposals = pendingProposals(reader, view);
      const attention = floatingThreadAttention({
        approvals: approvals.length + alerted.approvals.length,
        agentControlProposals: proposals.length,
        userInputs: (model?.pendingUserInputs.length ?? 0) + alerted.questions.length,
        secretRequests: secrets.requests.length,
        userActionRequests: userActions.requests.length,
      });
      return {
        state: {
          attention,
          attentionLabel:
            attention === null
              ? null
              : attention === "approval"
                ? "Approval needed"
                : "Input needed",
        },
        lists: {
          approvals: [
            ...approvals.map((approval) =>
              wireApproval(approval, view, answerOf("approval", approvalIdOf(approval))),
            ),
            ...alerted.approvals.map((approval) => alertApproval(approval, view)),
          ],
          questions: [
            ...questions.map((question) =>
              wireQuestion(reader, view, question, answerOf("question", questionIdOf(question))),
            ),
            ...alerted.questions.map((question) => alertQuestion(reader, view, question)),
          ],
          secrets: secrets.requests.map((request) =>
            wireSecret(request, secrets.access, answerOf("secret", request.requestId)),
          ),
          userActions: userActions.requests.map((request) =>
            wireUserAction(
              reader,
              request,
              userActions,
              answerOf("user-action", request.requestId),
            ),
          ),
          proposals: proposals.map((proposal) =>
            wireProposal(services, proposal, view, answerOf("proposal", proposal.proposalId)),
          ),
        },
      };
    },
    subscribe: (onChange) => {
      const release = reader.retain(false);
      const alert = createAlertExcerpt(services.core.platform.notifications, reader.ref, onChange);
      excerpt = alert;
      const followLiveDetail = () => {
        if (reader.read().detailIsCurrent) alert.replacedByLive();
      };
      followLiveDetail();
      let stopProposals: (() => void) | null = null;
      // The machine's proposal stream runs only while its owner has Agent Control switched on.
      const followProposals = () => {
        const wanted = agentControlEnabled(reader.read());
        if (wanted && stopProposals === null) {
          stopProposals = services.agentControl.retain(environmentId);
        } else if (!wanted && stopProposals !== null) {
          stopProposals();
          stopProposals = null;
        }
      };
      followProposals();
      const previews = followCopyPreviews(services, reader, onChange);
      previews.load();
      const stop = subscribeAll(
        [
          (listener) =>
            reader.subscribe(() => {
              followProposals();
              followLiveDetail();
              listener();
            }),
          subscribeQuestionDrafts,
          (listener) =>
            useAgentControlStore.subscribe(() => {
              previews.load();
              listener();
            }),
          // Which machines this phone may write to decides who can approve a copy.
          (listener) =>
            services.core.copyNodes.catalog.subscribe(() => {
              // A copy's destination may have just become known.
              previews.load();
              listener();
            }),
          services.overlays.answers.subscribe,
          // Requests expire with time alone.
          every(USER_ACTION_EXPIRY_RECHECK_MS),
        ],
        onChange,
      );
      return () => {
        stop();
        stopProposals?.();
        previews.stop();
        alert.stop();
        excerpt = null;
        release();
      };
    },
  };
}
