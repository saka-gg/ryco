import {
  agentMessageFoldOf,
  browserElementReferenceKey,
  buildCollapsedProposedPlanPreviewMarkdown,
  deriveDisplayedUserMessageContext,
  fileReferenceKey,
  formatBrowserElementLabel,
  formatBrowserElementTitle,
  formatFileReferenceLabel,
  formatFileReferenceTitle,
  isProposedPlanCollapsible,
  proposedPlanTitle,
  stripDisplayedPlanMarkdown,
} from "@ryco/client-runtime/state/composer";
import {
  describeModelSwitch,
  FORK_HANDOFF_COPY,
  forkHandoffEndpointLabels,
  forkHandoffHeadline,
  forkHandoffRetryHint,
  isCwdRelocationHandoff,
  isForkHandoff,
  MESSAGE_TEXT_PREVIEW_COPY,
  readHtmlRenderAttachment,
  resumeFallbackHandoffCopy,
  resumeFallbackHandoffHeadline,
  resumeFallbackHandoffRetryHint,
  USER_INPUT_EXCHANGE_COPY,
  userInputExchangeCancelledLabel,
  type ContextHandoffTimelineEntry,
  type ForkOriginTimelineEntry,
  type TimelineEntry,
} from "@ryco/client-runtime/state/session";
import {
  isChatFileAttachment,
  isChatImageAttachment,
  type ChatAttachment,
  type ChatMessage,
  type ProposedPlan,
} from "@ryco/client-runtime/state/threads";
import type { ContextHandoffEndpointSnapshot, ServerProvider } from "@ryco/contracts";
import { formatAttachmentBytes } from "@ryco/shared/attachmentPreview";
import { quoteCitationsToPlainText } from "@ryco/shared/quoteCitations";

import type { WireAttachment, WireRow, WireStep } from "./contract.ts";
import {
  CONTEXT_HANDOFF_ENDPOINT_LABELERS,
  contextHandoffMarkerAccessibilityLabel,
  contextHandoffModelLabel,
} from "./model/contextHandoffModel.ts";
import type { ForkOriginRowModel } from "./model/forkOriginRowModel.ts";
import {
  foldLabelsToFit,
  type ActivityFold,
  type ActivityRow,
} from "./model/threadActivityFold.ts";
import { isVideoFileAttachment, readAttachmentDimensions } from "./model/threadAttachmentModel.ts";
import { HTML_RENDER_AUTO_LOAD_MAX_BYTES } from "./model/htmlRenderSource.ts";
import { pageFrames } from "./pageMessages.ts";
import type { ThreadListRow } from "./model/threadTimelineList.ts";

type WireMessage = NonNullable<WireRow["message"]>;
type WireMarker = NonNullable<WireRow["marker"]>;

/** What a row shows that is not in the row: it is rebuilt only when one of these changes. */
export interface RowSurroundings {
  readonly isSending: (messageId: string) => boolean;
  /** Said under a steered message that the running turn has not gone on from yet. */
  readonly pickupLabelOf: (message: ChatMessage) => string | null;
  /** Said over a message with which an app outside Ryco started the chat. */
  readonly startedByOf: (message: ChatMessage) => string | null;
  readonly changesOf: (messageId: string) => WireMessage["changes"];
  /** Replies that show a copy button (`copyableReplyIds`). */
  readonly copyableReplies: ReadonlySet<string>;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly forkOrigin: (marker: ForkOriginTimelineEntry) => ForkOriginRowModel;
}

/** Larger files load when they are tapped. */
export const AUTO_LOAD_MAX_BYTES = 12 * 1024 * 1024;

const PARTS = { message: null, work: null, plan: null, exchange: null, marker: null } as const;
const NO_MARKER_PARTS = {
  tone: "normal",
  statusLabel: null,
  lines: [],
  from: null,
  moreSourcesLabel: null,
  to: null,
  link: null,
  tasks: [],
  accessibilityHint: null,
} as const;

export const stepsLabel = (count: number) => `${count} ${count === 1 ? "step" : "steps"}`;

function attachmentKind(attachment: ChatAttachment): WireAttachment["kind"] {
  if (isChatImageAttachment(attachment)) return "image";
  if (!isChatFileAttachment(attachment)) return "unknown";
  if (readHtmlRenderAttachment(attachment) !== undefined) return "page";
  const { mimeType } = attachment;
  if (isVideoFileAttachment(attachment)) return "video";
  return mimeType.toLowerCase().startsWith("audio/") ? "audio" : "file";
}

/** `inPlace`: a message of the agent's, whose pages show in the conversation itself. */
export function wireAttachment(
  attachment: ChatAttachment,
  messageId: string,
  inPlace = false,
): WireAttachment {
  const kind = attachmentKind(attachment);
  if (!isChatImageAttachment(attachment) && !isChatFileAttachment(attachment)) {
    return {
      id: attachment.id ?? "",
      messageId,
      kind,
      name: attachment.name ?? "Attachment",
      mimeType: attachment.mimeType ?? "",
      detail: "Update the app to open this attachment.",
      sizeBytes: 0,
      width: null,
      height: null,
      autoLoad: false,
      frames: null,
    };
  }
  const dimensions = readAttachmentDimensions(attachment);
  const render = kind === "page" ? readHtmlRenderAttachment(attachment)?.htmlRender : undefined;
  const { id, name, mimeType, sizeBytes } = attachment;
  return {
    id,
    messageId,
    kind,
    name: render?.title ?? name,
    mimeType,
    detail: `${mimeType} · ${formatAttachmentBytes(sizeBytes)}`,
    sizeBytes,
    width: dimensions?.width ?? null,
    height: dimensions?.height ?? null,
    autoLoad:
      kind !== "file" &&
      sizeBytes <= (kind === "page" ? HTML_RENDER_AUTO_LOAD_MAX_BYTES : AUTO_LOAD_MAX_BYTES),
    // A page the reader sent along is a file of theirs, as in Ryco's other clients.
    frames: render !== undefined && inPlace ? pageFrames(render) : null,
  };
}

function messageContexts(
  context: ReturnType<typeof deriveDisplayedUserMessageContext>,
): WireMessage["contexts"] {
  return [
    ...context.browserElements.map((element, index) => ({
      id: `browser:${index}:${browserElementReferenceKey(element)}`,
      kind: "browser" as const,
      label: formatBrowserElementLabel(element),
      title: formatBrowserElementTitle(element),
      comment: element.comment ?? null,
    })),
    ...context.fileReferences.map((reference, index) => ({
      id: `file:${index}:${fileReferenceKey(reference)}`,
      kind: "file" as const,
      label: formatFileReferenceLabel(reference),
      title: formatFileReferenceTitle(reference),
      comment: reference.comment ?? null,
    })),
    ...context.contexts.map(({ header }, index) => ({
      id: `terminal:${index}`,
      kind: "terminal" as const,
      label: header,
      title: header,
      comment: null,
    })),
  ];
}

/** What a message's row shows as its text: of the reader's own, without what was attached to it. */
export function shownMessageText({ role, text }: Pick<ChatMessage, "role" | "text">): string {
  return role === "user"
    ? quoteCitationsToPlainText(deriveDisplayedUserMessageContext(text).visibleText)
    : text;
}

function messageRow(
  row: Extract<ThreadListRow, { readonly kind: "entry" }>,
  message: ChatMessage,
  { isSending, pickupLabelOf, startedByOf, changesOf, copyableReplies }: RowSurroundings,
) {
  const fold = agentMessageFoldOf(message);
  const context = message.role === "user" ? deriveDisplayedUserMessageContext(message.text) : null;
  const text = shownMessageText(message);
  // One page is right above the reply; several are listed at its foot, to find them again.
  const pages = row.turnHtmlRenders ?? [];
  return {
    ...PARTS,
    kind: message.role,
    text: text.trim().length > 0 ? text : "",
    streaming: message.streaming,
    message: {
      messageId: message.id,
      steered: message.dispatchMode === "steer",
      pickupLabel: pickupLabelOf(message),
      startedBy: startedByOf(message),
      sending: isSending(message.id),
      fold: fold === null ? null : { label: fold.label, summary: fold.summary },
      contexts: context === null ? [] : messageContexts(context),
      attachments: [
        ...(message.attachments ?? []).map((attachment) =>
          wireAttachment(attachment, message.id, message.role !== "user"),
        ),
        ...(pages.length > 1 ? pages : []).map((page) =>
          wireAttachment(page.attachment, page.messageId),
        ),
      ],
      wholeTextLabel:
        message.textPreview === undefined
          ? null
          : MESSAGE_TEXT_PREVIEW_COPY.show(message.textPreview.fullLength),
      canCopy:
        message.role === "assistant"
          ? copyableReplies.has(message.id)
          : !message.streaming && message.text.trim().length > 0,
      canEdit: row.editable === true,
      canUndoFiles: row.undoable === true,
      changes: message.streaming ? null : changesOf(message.id),
      forkMessageId: row.forkable === true ? (row.forkReply?.id ?? message.id) : null,
    },
  };
}

function planRow(plan: ProposedPlan, canImplement: boolean) {
  return {
    ...PARTS,
    kind: "plan" as const,
    text: stripDisplayedPlanMarkdown(plan.planMarkdown),
    streaming: false,
    plan: {
      planId: plan.id,
      title: proposedPlanTitle(plan.planMarkdown) ?? "Plan",
      preview: isProposedPlanCollapsible(plan.planMarkdown)
        ? buildCollapsedProposedPlanPreviewMarkdown(plan.planMarkdown)
        : null,
      implemented: plan.implementedAt !== null,
      canImplement,
    },
  };
}

function markerRow(text: string, marker: WireMarker) {
  return { ...PARTS, kind: "marker" as const, text, streaming: false, marker };
}

const endpoint = (snapshot: ContextHandoffEndpointSnapshot) => ({
  driver: snapshot.driverKind,
  label: contextHandoffModelLabel(snapshot),
});

function handoffRow(marker: ContextHandoffTimelineEntry) {
  const failed = marker.status === "failed";
  const uncertain = marker.status === "delivery-uncertain";
  const resumed = resumeFallbackHandoffCopy(marker);
  const fork = isForkHandoff(marker);
  const base = {
    ...NO_MARKER_PARTS,
    tone: failed ? ("failed" as const) : uncertain ? ("warning" as const) : ("normal" as const),
    // A fork's headline already says how the delivery went.
    statusLabel: fork ? null : failed ? "Failed" : uncertain ? "Delivery uncertain" : null,
    accessibilityLabel: contextHandoffMarkerAccessibilityLabel(marker),
  };
  const lines = (retryHint: string | null) => (retryHint === null ? [] : [retryHint]);
  if (resumed) {
    return markerRow(resumeFallbackHandoffHeadline(resumed, marker.status), {
      ...base,
      kind: isCwdRelocationHandoff(marker) ? "relocated" : "resumed",
      lines: lines(resumeFallbackHandoffRetryHint(resumed, marker)),
      accessibilityHint: resumed.explanation,
    });
  }
  if (fork) {
    const labels = forkHandoffEndpointLabels(marker, CONTEXT_HANDOFF_ENDPOINT_LABELERS);
    return markerRow(forkHandoffHeadline(marker.status, labels.target, labels.source), {
      ...base,
      kind: "fork-session",
      lines: lines(forkHandoffRetryHint(marker)),
      accessibilityHint: FORK_HANDOFF_COPY.explanation,
    });
  }
  const [source] = marker.sources;
  return markerRow("Context handoff", {
    ...base,
    kind: "handoff",
    from: source === undefined ? null : endpoint(source),
    moreSourcesLabel: marker.sources.length > 1 ? `+${marker.sources.length - 1}` : null,
    to: endpoint(marker.target),
  });
}

function forkOriginRow(model: ForkOriginRowModel) {
  return markerRow(model.headline, {
    ...NO_MARKER_PARTS,
    kind: "fork-origin",
    lines: [
      ...(model.sourceUnavailable === null ? [] : [model.sourceUnavailable]),
      model.providerLine,
      model.checkoutLine,
      ...model.notices,
    ],
    link:
      model.sourceThreadId === null
        ? null
        : { threadId: model.sourceThreadId, messageId: model.sourceMessageId },
    tasks: model.tasks.map((task) => ({
      taskId: task.taskId,
      text: task.text,
      environmentId: task.open?.environmentId ?? null,
      offlineLabel: task.offline,
    })),
    accessibilityLabel: model.accessibilityLabel,
  });
}

/** The row's content, or null for one that has nothing to say. */
function entryRow(
  row: Extract<ThreadListRow, { readonly kind: "entry" }>,
  entry: TimelineEntry,
  around: RowSurroundings,
): Omit<WireRow, "id" | "createdAt"> | null {
  switch (entry.kind) {
    case "message":
      return messageRow(row, entry.message, around);
    case "proposed-plan":
      return planRow(entry.proposedPlan, row.planActionable === true);
    case "user-input-exchange": {
      const { exchange } = entry;
      return {
        ...PARTS,
        kind: "exchange",
        text: exchange.questions.map(({ question }) => question).join("\n"),
        streaming: false,
        exchange: {
          questions: exchange.questions.map((question, index) => ({
            id: `${index}`,
            header: question.header,
            question: question.question,
            optionsLabel: question.options.length > 0 ? question.options.join(" · ") : null,
            answer: exchange.cancelled
              ? null
              : (question.answer ?? USER_INPUT_EXCHANGE_COPY.noAnswer),
          })),
          cancelledLabel: exchange.cancelled ? userInputExchangeCancelledLabel(exchange) : null,
        },
      };
    }
    case "context-compaction":
      return markerRow("Context compacted", {
        ...NO_MARKER_PARTS,
        kind: "compaction",
        accessibilityLabel: "Context compacted",
      });
    case "model-switch": {
      const change = describeModelSwitch(entry.marker, around.providers);
      return change === null
        ? null
        : markerRow(change.label, {
            ...NO_MARKER_PARTS,
            kind: "model-switch",
            accessibilityLabel: `Switched from ${change.from} to ${change.to}`,
          });
    }
    case "context-handoff":
      return handoffRow(entry.marker);
    case "fork-origin":
      return forkOriginRow(around.forkOrigin(entry.marker));
    case "work":
      // Work is folded before the list sees it.
      return null;
  }
}

function wireStep(rowId: string, step: ActivityRow): WireStep {
  const failed = step.exitCode !== null ? step.exitCode !== 0 : step.tone === "error";
  return {
    id: step.id,
    rowId,
    heading: step.heading,
    subtitle: step.command ?? step.detail,
    subtitleIsCommand: step.command !== null,
    tone: step.tone,
    running: !step.completed,
    failed: step.completed && failed,
    statusLabel: !step.completed
      ? "running"
      : failed && step.exitCode !== null
        ? `exit ${step.exitCode}`
        : null,
    expandable: step.output !== null || step.changedFiles.length > 0,
  };
}

interface Wired {
  readonly row: WireRow | null;
  readonly steps: ReadonlyArray<WireStep>;
}
const NO_STEPS: ReadonlyArray<WireStep> = [];

function wireFold(fold: ActivityFold, createdAt: string): Wired {
  const count = stepsLabel(fold.rows.length);
  return {
    row: {
      ...PARTS,
      id: fold.id,
      createdAt,
      kind: "work",
      text: fold.label,
      streaming: fold.status === "running",
      work: {
        running: fold.status === "running",
        labels: foldLabelsToFit(fold),
        trailingLabel: fold.durationLabel ?? count,
        accessibilityLabel: `${fold.label}. ${count}.`,
        agentsLabel: fold.rows.some((step) => step.agentTask === true) ? "Agents" : null,
        thought:
          fold.liveThought === null
            ? null
            : { text: fold.liveThought.text, beforeStepId: fold.liveThought.beforeRowId },
      },
    },
    steps: fold.rows.map((step) => wireStep(fold.id, step)),
  };
}

/**
 * Turns the feed's rows into what crosses the bridge. A row whose content did not change keeps
 * its object, so a streamed word costs one comparison per row and sends that word alone.
 */
export function createRowWire() {
  const known = new WeakMap<
    ThreadListRow,
    { readonly surroundings: string; readonly wired: Wired }
  >();
  /** What the row takes from its surroundings, as one comparable value. */
  const surroundingsOf = (row: ThreadListRow, around: RowSurroundings): string => {
    if (row.kind !== "entry") return "";
    const { entry } = row;
    if (entry.kind === "message") {
      const { id } = entry.message;
      return `${around.isSending(id)}:${around.pickupLabelOf(entry.message) ?? ""}:${around.startedByOf(entry.message) ?? ""}:${around.copyableReplies.has(id)}:${around.changesOf(id)?.label ?? ""}`;
    }
    if (entry.kind === "model-switch") {
      return describeModelSwitch(entry.marker, around.providers)?.label ?? "";
    }
    return entry.kind === "fork-origin" ? JSON.stringify(around.forkOrigin(entry.marker)) : "";
  };
  const wire = (
    row: ThreadListRow,
    around: RowSurroundings,
    createdAtOf: (fold: ActivityFold) => string,
  ): Wired => {
    const surroundings = surroundingsOf(row, around);
    const last = known.get(row);
    if (last?.surroundings === surroundings) return last.wired;
    let wired: Wired;
    if (row.kind === "activity-fold") wired = wireFold(row, createdAtOf(row));
    else {
      const content = entryRow(row, row.entry, around);
      wired = {
        row: content && { ...content, id: row.id, createdAt: row.entry.createdAt },
        steps: NO_STEPS,
      };
    }
    known.set(row, { surroundings, wired });
    return wired;
  };
  return (
    rows: ReadonlyArray<ThreadListRow>,
    around: RowSurroundings,
    createdAtOf: (fold: ActivityFold) => string,
  ): { readonly rows: ReadonlyArray<WireRow>; readonly steps: ReadonlyArray<WireStep> } => {
    const wired = rows.map((row) => wire(row, around, createdAtOf));
    return {
      rows: wired.flatMap(({ row }) => (row === null ? [] : [row])),
      steps: wired.flatMap(({ steps }) => steps),
    };
  };
}
