import { i18n } from "@ryco/client-runtime/i18n";
import { mobileFilesMessages } from "@ryco/client-runtime/i18n/messages/mobileFiles";
import { mobileProjectWorkspacesMessages } from "@ryco/client-runtime/i18n/messages/mobileProjectWorkspaces";
import {
  diskUsageMeasuring,
  readingTotal,
  type DiskUsageReading,
} from "@ryco/client-runtime/projectSettings/diskUsage";
import {
  resolveWorkspaceReview,
  workspaceReviewEffectParts,
  type WorkspaceReviewFailure,
  type WorkspaceReviewPreview,
} from "@ryco/client-runtime/projectSettings/workspaceReview";
import { workspaceLostWorkFacts } from "@ryco/client-runtime/projectSettings/workspaces";
import type { WorktreeId } from "@ryco/contracts";
import { formatBytes } from "@ryco/shared/byteSize";

import type { TopicValue } from "../../bridge/implement.ts";
import {
  projectWorkspacesView,
  workspaceActionLabel,
  workspaceReviewConversationCopy,
  workspaceRowDetail,
} from "../projects/sections.ts";
import type { projectWorkspacesContract } from "./contract.ts";
import type { ProjectWorkspaceInspection } from "./data.ts";

type Value = TopicValue<typeof projectWorkspacesContract.topics.section>;
const files = () => i18n.translator(i18n.getSnapshot(), mobileFilesMessages);
export const translator = () =>
  i18n.translator(i18n.getSnapshot(), mobileProjectWorkspacesMessages);

export interface DeleteReview {
  readonly worktreeId: WorktreeId;
  readonly name: string;
  readonly deleting: boolean;
  readonly token: string;
  readonly check: () => void;
  readonly last: WorkspaceReviewPreview | null;
  current: WorkspaceReviewPreview | null;
  applying: boolean;
  failure: WorkspaceReviewFailure | null;
  /** Undefined while the optional summary is in flight. */
  summary: string | null | undefined;
}

export function resolved(review: DeleteReview) {
  return resolveWorkspaceReview({
    previewDenied: null,
    lifecycleAvailable: true,
    current: review.current,
    last: review.last,
  });
}

function reviewView(review: DeleteReview, enabled: boolean): Value["state"]["review"] {
  const t = translator();
  const { shown, preview, losesWork, conversationCount, blocked, view } = resolved(review);
  const { failure, applying, deleting, name } = review;
  const branch = shown?.workspace.branch;
  const deletedBranch = shown && workspaceReviewEffectParts(shown).deletesBranch;
  const error =
    failure !== null
      ? {
          title: t(failure.tone === "warning" ? "review.partial" : "review.deleteFailed"),
          detail: [failure.message, failure.detail].filter(Boolean).join("\n"),
          partial: failure.tone === "warning",
        }
      : view?.status === "error"
        ? {
            title: t(review.current?.status === "ready" ? "review.outdated" : "review.failed"),
            detail: review.current?.status === "error" ? review.current.message || null : null,
            partial: false,
          }
        : null;
  const loss = shown && losesWork && !error;
  return {
    title: t("review.title"),
    name,
    branch: branch && branch !== name ? branch : null,
    close: t(error ? "close" : "cancel"),
    applying,
    loading: view === null ? t("review.loading") : null,
    effect:
      shown && !error
        ? deletedBranch
          ? t(shown.effects.removeCheckout ? "review.checkoutBranch" : "review.workspaceBranch", {
              branch: deletedBranch,
            })
          : t(shown.effects.removeCheckout ? "review.checkout" : "review.workspace")
        : null,
    loss: loss ? t("review.loss") : null,
    facts: loss
      ? workspaceLostWorkFacts(shown.workspace, t)
          .map((f) => f.label)
          .join(" · ") || null
      : null,
    summary: loss ? (review.summary === undefined ? t("review.summary") : review.summary) : null,
    blockers:
      shown && !error && shown.blockers.length > 0
        ? [t("review.blocked"), ...shown.blockers].join("\n")
        : null,
    conversations:
      conversationCount > 0 && !error
        ? { deleting, ...workspaceReviewConversationCopy(conversationCount, deleting, files()) }
        : null,
    failure: error,
    retry: error || blocked ? t("retry") : null,
    confirmation:
      preview && !blocked && !error && !applying && enabled
        ? {
            token: review.token,
            label: t(losesWork ? "review.anyway" : "review.title"),
            question: losesWork ? t("review.confirm") : null,
            warning: losesWork ? t("review.warning") : null,
          }
        : null,
  };
}

export function sectionView(input: {
  readonly inspection: ProjectWorkspaceInspection;
  readonly disk: DiskUsageReading;
  readonly measure: boolean;
  readonly unavailable: string | null;
  readonly busy: string | null;
  readonly error: string | null;
  readonly review: DeleteReview | null;
}): Value {
  const t = translator();
  const { inspection, disk, unavailable, busy, review } = input;
  const labels = files();
  const view = projectWorkspacesView(
    { summaries: inspection.status === "ready" ? inspection.summaries : [], disk },
    t,
  );
  const total = readingTotal(disk);
  const measuring = diskUsageMeasuring(disk);
  const loading =
    inspection.status === "loading" || (inspection.status === "ready" && inspection.refreshing);
  const edit = unavailable === null && !loading && busy === null;
  const error =
    inspection.status === "error"
      ? [t("inspectFailed"), inspection.message].filter(Boolean).join("\n")
      : input.error;
  return {
    state: {
      title: labels("section.workspaces"),
      disk: t("disk"),
      measuring,
      total: total
        ? total.partial
          ? t("lowerBound", { size: formatBytes(total.bytes) })
          : formatBytes(total.bytes)
        : t(measuring ? "measuring" : "unavailable"),
      measure: input.measure && !measuring ? t("measure") : null,
      diskError: input.measure && disk.status === "unavailable" ? t("diskFailed") : null,
      footer: t(view.diskPartial ? "partial" : "main"),
      status:
        inspection.status === "unavailable"
          ? t("unsupported")
          : loading
            ? t("loading")
            : inspection.status === "ready" && view.rows.length === 0
              ? t("noWorktrees")
              : null,
      unavailable,
      error,
      retry: error ? t("retry") : null,
      cancel: t("cancel"),
      review: review && reviewView(review, edit),
    },
    lists: {
      workspaces: view.rows.map((row) => {
        const working = busy === row.worktreeId;
        const actions = edit && !review ? row.actions : [];
        return {
          id: row.worktreeId,
          title: row.title,
          detail: workspaceRowDetail(row, labels) ?? null,
          value: working ? t("working") : row.disk,
          busy: working,
          archive: actions.includes("archive") ? workspaceActionLabel("archive", labels) : null,
          restore: actions.includes("restore") ? workspaceActionLabel("restore", labels) : null,
          reviewDelete: actions.includes("delete-workspace")
            ? workspaceActionLabel("delete-workspace", labels)
            : null,
        };
      }),
    },
  };
}
