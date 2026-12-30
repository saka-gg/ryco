import { i18n } from "@ryco/client-runtime/i18n";
import { mobileTaskSourceMessages } from "@ryco/client-runtime/i18n/messages/mobileTaskSource";
import { pullRequestsReviewMessages } from "@ryco/client-runtime/i18n/messages/pullRequestsReview";
import {
  guideSectionOf,
  splitFilePath,
  type ChangeRequestChecksSummary,
  type GuideSection,
} from "@ryco/client-runtime/state/pull-request-review";
import {
  isUnarchivedThreadEntry,
  resolveThreadWorkspacePullRequestLink,
  type Project,
} from "@ryco/client-runtime/state/threads";
import type { ChangeRequestReviewThread, SourceControlChangeRequestDetail } from "@ryco/contracts";
import type { ChangeRequestHostCapabilities } from "@ryco/shared/changeRequestHostCapabilities";

import type { TopicValue } from "../../bridge/implement.ts";
import type { NodeSessionRole } from "../../connection/nodeRoleAccess.ts";
import { relativeTime } from "../../model/relativeTime.ts";
import type { Workspace } from "../chats/sources.ts";
import { diffWords } from "../review/diffWire.ts";
import type { pullRequestsContract } from "./contract.ts";
import {
  pullRequestThreadActions,
  rerunnablePullRequestRuns,
} from "./model/pullRequestActionsModel.ts";
import { pullRequestActionBarModel } from "./model/pullRequestActionBarModel.ts";
import { describeCheckCounts, shortCheckCounts } from "./model/pullRequestCheckRingModel.ts";
import {
  checkRowDetail,
  moreRepliesNote,
  REVIEWER_STATE_SYMBOL,
  REVIEWER_STATE_WORD,
  reviewButtonLabel,
} from "./model/pullRequestConfirmations.ts";
import { derivePullRequestCheckSections } from "./model/pullRequestDetailModel.ts";
import type {
  PullRequestConversationRow,
  PullRequestDetailItem,
  PullRequestHeader,
  PullRequestNextStep,
  PullRequestReviewVerdict,
  PullRequestThreadModel,
} from "./model/pullRequestDetailModel.ts";
import type { PullRequestReviewProgress } from "./model/pullRequestFileReviewModel.ts";
import { pullRequestStateGlyph } from "./model/pullRequestGlyphModel.ts";
import { pullRequestCheckCounts } from "./model/pullRequestListModel.ts";
import {
  derivePullRequestReviewers,
  type PullRequestReviewerState,
} from "./model/pullRequestPeopleModel.ts";
import { derivePullRequestStackNavigator } from "./model/pullRequestStackModel.ts";
import {
  checkCounts,
  checkGlyph,
  diffStats,
  labelOf,
  mention,
  pullRequestText,
  stateGlyph,
  timeLabel,
  type Tone,
} from "./presentation.ts";
import type { PullRequestActionsControl } from "./pullRequestActions.ts";

/** What the detail topic says for one reading; no reads and no state here. */

export type DetailValue = TopicValue<(typeof pullRequestsContract)["topics"]["detail"]>;
type DetailState = DetailValue["state"];
type DetailRow = DetailValue["lists"]["rows"][number];
type Thread = Extract<DetailRow["content"], { readonly kind: "post" }>["threads"][number];

const reviewText = () => i18n.translator(i18n.getSnapshot(), pullRequestsReviewMessages);
const shortcutText = () => i18n.translator(i18n.getSnapshot(), mobileTaskSourceMessages);

const VERDICT_TONE: Readonly<Record<PullRequestReviewVerdict, Tone>> = {
  approved: "success",
  "changes-requested": "warning",
  commented: "neutral",
  dismissed: "neutral",
};

const REVIEWER_TONE: Readonly<Record<PullRequestReviewerState, Tone>> = {
  approved: "success",
  "changes-requested": "warning",
  commented: "neutral",
  pending: "neutral",
};

/** What the reader may do with the review threads now. */
export interface ThreadRules {
  readonly threads: ReadonlyArray<ChangeRequestReviewThread>;
  readonly capabilities: ChangeRequestHostCapabilities;
  readonly role: NodeSessionRole | undefined;
  /** Why nothing can be sent now; null when it can. */
  readonly blocked: boolean;
  /** What the reader just chose per thread, before the host has said so. */
  readonly chosen: ReadonlyMap<string, boolean>;
  /** Another change is on its way; one goes out at a time. */
  readonly busy: boolean;
}

export function threadOf(thread: PullRequestThreadModel, rules: ThreadRules): Thread {
  const words = reviewText();
  const source = rules.threads.find((entry) => entry.id === thread.id);
  const chosen = rules.chosen.get(thread.id);
  const resolved = chosen ?? thread.resolved;
  const offered =
    source === undefined || rules.blocked
      ? { reply: false, resolve: false }
      : pullRequestThreadActions({ thread: source, ...rules });
  return {
    id: thread.id,
    location: thread.location,
    opens:
      source === undefined || !rules.capabilities.diff
        ? null
        : {
            path: source.path,
            line: source.isOutdated || source.line === null ? null : String(source.line),
            side: source.isOutdated || source.line === null ? null : source.side,
          },
    resolved: resolved ? words("thread.resolved") : null,
    outdated: thread.outdated ? words("thread.outdated") : null,
    comments: thread.comments.map((comment) => ({
      id: comment.id,
      author: mention(comment.author),
      time: timeLabel(comment.atMs),
      body: comment.body,
    })),
    more: moreRepliesNote(thread.moreComments),
    replyLabel: offered.reply ? pullRequestText()("reply") : null,
    // The other way stays in the same place while the first one is on its way.
    resolve:
      offered.resolve || chosen !== undefined
        ? {
            label: words(resolved ? "thread.unresolve" : "thread.resolve"),
            resolves: !resolved,
            enabled: !rules.busy,
          }
        : null,
  };
}

function conversationOf(row: PullRequestConversationRow, rules: ThreadRules): DetailRow["content"] {
  const actor = (text: string, tone: Tone = "neutral") => ({
    author: mention(row.author),
    text,
    tone,
    time: timeLabel(row.atMs),
  });
  switch (row.kind) {
    case "comment":
      return {
        kind: "post",
        actor: actor(pullRequestText()("detail.commented")),
        body: row.body,
        threads: [],
      };
    case "review":
      return {
        kind: "post",
        actor: actor(row.text, VERDICT_TONE[row.verdict]),
        body: row.body,
        threads: row.threads.map((thread) => threadOf(thread, rules)),
      };
    case "thread":
      return {
        kind: "post",
        actor: actor(pullRequestText()("detail.commentedLine")),
        body: null,
        threads: [threadOf(row.thread, rules)],
      };
    case "commits":
      return {
        kind: "event",
        actor: actor(row.text),
        commits: row.commits.map((commit) => ({
          id: commit.oid,
          shortId: commit.shortOid,
          title: commit.headline,
          checks:
            commit.checks === null || commit.checks === "none" ? null : checkGlyph(commit.checks),
        })),
      };
    case "event":
      return { kind: "event", actor: actor(row.text), commits: [] };
  }
}

/** What the reader may do with the files now. */
export interface FileRules {
  /** Null where no host keeps which files were viewed. */
  readonly progress: PullRequestReviewProgress | null;
  readonly canMark: boolean;
  /** Marks on their way. */
  readonly marking: ReadonlySet<string>;
  readonly canOpenCommits: boolean;
  /** What was said about each file, in words. */
  readonly comments: ReadonlyMap<string, string>;
}

export const viewedMark = (
  path: string,
  rules: Pick<FileRules, "progress" | "canMark" | "marking">,
) =>
  rules.progress && {
    label: pullRequestText()("files.viewed"),
    on: rules.progress.stateByPath.get(path) === "viewed",
    enabled: rules.canMark && !rules.marking.has(path),
  };

/** Null without marks: nothing says how far the reader is. */
export function filesProgress(progress: PullRequestReviewProgress | null): DetailState["progress"] {
  if (progress === null || progress.total === 0) return null;
  const t = pullRequestText();
  const { viewed, total, firstUnviewed } = progress;
  return {
    label: t("files.progress", { viewed, total }),
    viewed,
    total,
    openLabel:
      firstUnviewed === null
        ? null
        : viewed === 0
          ? t("files.start")
          : t("files.continue", { name: splitFilePath(firstUnviewed).name }),
    path: firstUnviewed,
  };
}

export function commitHeader(
  detail: SourceControlChangeRequestDetail | null,
  sha: string | undefined,
): DetailState["commit"] {
  if (sha === undefined || detail === null) return null;
  const commit = detail.commits?.find((entry) => entry.oid === sha);
  const shortId = commit?.shortOid ?? sha.slice(0, 8);
  return {
    title: commit?.messageHeadline || shortId,
    detail: [shortId, commit?.author].filter(Boolean).join(" · "),
    allLabel: pullRequestText()("commit.all", { reference: `#${detail.number}` }),
  };
}

/** The files under the headings of the review guide, where there is more than one group. */
export function withGuideSections(
  items: ReadonlyArray<PullRequestDetailItem>,
): ReadonlyArray<PullRequestDetailItem> {
  const sectionOf = (item: PullRequestDetailItem) =>
    // Before the changes are here only names are known, in another order.
    item.kind === "file" && item.row.status !== null ? guideSectionOf(item.row) : null;
  const counts = new Map<GuideSection, number>();
  for (const item of items) {
    const section = sectionOf(item);
    if (section !== null) counts.set(section, (counts.get(section) ?? 0) + 1);
  }
  if (counts.size < 2) return items;
  const t = pullRequestText();
  let last: GuideSection | null = null;
  return items.flatMap((item) => {
    const section = sectionOf(item);
    if (section === null || section === last) return [item];
    last = section;
    return [
      {
        kind: "section" as const,
        key: `guide:${section}`,
        title: t(`files.${section}`),
        detail: String(counts.get(section)),
      },
      item,
    ];
  });
}

export function detailRowOf(
  item: PullRequestDetailItem,
  rules: ThreadRules & FileRules,
): DetailRow {
  const id = item.key;
  switch (item.kind) {
    case "section":
      return { id, content: { kind: "section", title: item.title, detail: item.detail } };
    case "description":
      return { id, content: { kind: "description", body: item.body } };
    case "conversation":
      return { id, content: conversationOf(item.row, rules) };
    case "check":
      return {
        id,
        content: {
          kind: "check",
          state: checkGlyph(item.row.overall),
          title: item.row.label,
          detail: checkRowDetail(item.row),
          url: item.row.url,
        },
      };
    case "commit":
      return {
        id,
        content: {
          kind: "commit",
          title: item.row.messageHeadline || item.row.shortOid,
          shortId: item.row.shortOid,
          author: item.row.author || null,
          id: item.row.oid,
          copyLabel: shortcutText()("pull.copyCommit"),
          opens: rules.canOpenCommits,
        },
      };
    case "file": {
      const { name, directory } = splitFilePath(item.row.path);
      return {
        id,
        content: {
          kind: "file",
          name,
          directory: directory || null,
          status: item.row.status && {
            kind: item.row.status,
            label: diffWords()(`review.status.${item.row.status}`),
          },
          additions: item.row.binary ? null : item.row.additions,
          deletions: item.row.binary ? null : item.row.deletions,
          binaryLabel: item.row.binary ? pullRequestText()("detail.binary") : null,
          viewed: viewedMark(item.row.path, rules),
          comments: rules.comments.get(item.row.path) ?? null,
          path: item.row.path,
          copyLabel: shortcutText()("pull.copyPath"),
        },
      };
    }
    case "note":
      return { id, content: { kind: "note", text: item.text } };
  }
}

export function detailHeader(input: {
  readonly header: PullRequestHeader;
  readonly detail: SourceControlChangeRequestDetail | null;
  readonly project: Project | undefined;
  readonly hostName: string;
  readonly nextStep: PullRequestNextStep | null;
  readonly canCopyWebLink: boolean;
  readonly canEdit: boolean;
}): NonNullable<DetailState["header"]> {
  const { header, detail, project, nextStep } = input;
  const identity = project?.repositoryIdentity;
  const files = detail?.changedFiles;
  const t = pullRequestText();
  const shortcuts = shortcutText();
  return {
    repository: identity?.owner && identity.name ? `${identity.owner}/${identity.name}` : null,
    reference: `#${header.number}`,
    title: header.title,
    glyph: stateGlyph(
      pullRequestStateGlyph({
        state: header.stateTone === "draft" ? "open" : header.stateTone,
        isDraft: header.stateTone === "draft",
      }),
    ),
    branches: `${header.headRefName} → ${header.baseRefName}`,
    headBranch: header.headRefName,
    baseBranch: header.baseRefName,
    diff: diffStats(detail?.additions ?? null, detail?.deletions ?? null),
    files: files === undefined ? null : t("detail.files", { count: files }),
    author: header.author ? t("detail.author", { author: `@${header.author}` }) : null,
    url: header.url,
    openLabel: t("detail.open", { host: input.hostName }),
    menuLabel: t("detail.menu", { reference: `#${header.number}` }),
    copyWebLink: input.canCopyWebLink
      ? { label: t("detail.webLink"), accessibilityLabel: t("detail.webLinkLabel") }
      : null,
    startChatLabel: detail?.state === "open" ? shortcuts("pull.startChat") : null,
    addTaskLabel: t("detail.addTask"),
    copyBranchLabel: shortcuts("pull.copyBranch"),
    copyLinkLabel: shortcuts("pull.copyLink"),
    copiedLabel: shortcuts("pull.copied"),
    editLabel: input.canEdit ? t("detail.edit") : null,
    nextStep: nextStep && { label: nextStep.label, reason: nextStep.reason, tone: nextStep.tone },
  };
}

/** More than these are one tap away, in the Checks tab. */
const FAILING_CHECKS_SHOWN = 3;

export function detailChecks(checks: ChangeRequestChecksSummary): DetailState["checks"] {
  const t = pullRequestText();
  const counts = pullRequestCheckCounts(checks);
  return {
    title: t("checks"),
    counts: counts && checkCounts(counts),
    summary: counts ? shortCheckCounts(counts) : checks.description,
    accessibilityLabel: t("checks.label", {
      summary: counts ? describeCheckCounts(counts) : checks.description,
    }),
    failing: derivePullRequestCheckSections(checks)
      .flatMap((section) => section.rows)
      .filter((row) => row.overall === "failing")
      .slice(0, FAILING_CHECKS_SHOWN)
      .map((row) => ({
        id: row.id,
        title: row.label,
        detail: checkRowDetail(row),
        state: checkGlyph(row.overall),
        url: row.url,
      })),
  };
}

/** Null when there is nobody, no label, and nothing to change. */
export function detailPeople(
  detail: SourceControlChangeRequestDetail,
  can: { readonly reviewers: boolean; readonly labels: boolean },
): DetailState["people"] {
  const reviewers = derivePullRequestReviewers(detail);
  const labels = detail.labels ?? [];
  if (reviewers.length === 0 && labels.length === 0 && !can.reviewers && !can.labels) return null;
  const t = pullRequestText();
  return {
    reviewersTitle: t("reviewers"),
    labelsTitle: t("labels"),
    reviewers: reviewers.map(({ login, state }) => ({
      login,
      state: {
        symbol: REVIEWER_STATE_SYMBOL[state],
        tone: REVIEWER_TONE[state],
        label: REVIEWER_STATE_WORD[state],
      },
    })),
    labels: labels.map(labelOf),
    noReviewers: t("reviewers.none"),
    noLabels: t("labels.none"),
    editReviewers: can.reviewers ? t("reviewers.change") : null,
    editLabels: can.labels ? t("labels.change") : null,
  };
}

export function detailStack(
  detail: SourceControlChangeRequestDetail | null,
  number: number,
): DetailState["stack"] {
  const t = pullRequestText();
  const stack = derivePullRequestStackNavigator(detail?.stack, number);
  return (
    stack && {
      title: stack.positionLabel
        ? t("detail.stackPosition", { position: stack.positionLabel })
        : t("detail.stack"),
      base: t("detail.stackBase", { branch: stack.baseRefName }),
      layers: stack.layers.map((layer) => {
        const glyph = pullRequestStateGlyph(layer);
        return {
          number: String(layer.number),
          reference: `#${layer.number}`,
          title: layer.title,
          glyph: stateGlyph(glyph),
          current: layer.current,
          accessibilityLabel: t("detail.stackLayer", {
            position: layer.position,
            number: String(layer.number),
            title: layer.title,
            state: glyph.label,
          }),
        };
      }),
    }
  );
}

/** The chats whose workspace answers to this pull request, on any machine that has the repository. */
export function linkedChats(input: {
  readonly workspace: Workspace;
  readonly project: Project | undefined;
  readonly number: number | null;
}): DetailState["chats"] {
  const { project, number } = input;
  const { environments, projects, threads, worktrees } = input.workspace;
  if (project === undefined || number === null) return [];
  const repository = project.repositoryIdentity?.canonicalKey;
  const keyOf = (environmentId: string, id: string) => JSON.stringify([environmentId, id]);
  const same = new Set(
    projects
      .filter(
        (entry) =>
          (entry.environmentId === project.environmentId && entry.id === project.id) ||
          (repository !== undefined && entry.repositoryIdentity?.canonicalKey === repository),
      )
      .map((entry) => keyOf(entry.environmentId, entry.id)),
  );
  const workspaces = new Map(
    worktrees.map((worktree) => [keyOf(worktree.environmentId, worktree.id), worktree]),
  );
  const machines = new Map(environments.map((entry) => [entry.environmentId, entry.label]));
  const activeAt = (thread: {
    readonly createdAt: string;
    readonly updatedAt?: string | undefined;
  }) => thread.updatedAt ?? thread.createdAt;
  return threads
    .filter(isUnarchivedThreadEntry)
    .filter((thread) => {
      if (!thread.worktreeId) return false;
      if (!same.has(keyOf(thread.environmentId, thread.projectId))) return false;
      const worktree = workspaces.get(keyOf(thread.environmentId, thread.worktreeId));
      if (worktree === undefined) return false;
      // A server from before links names one pull request on the workspace itself.
      const link = resolveThreadWorkspacePullRequestLink(thread, worktree);
      return (link === undefined ? worktree.prNumber : link?.number) === number;
    })
    .toSorted((left, right) => activeAt(right).localeCompare(activeAt(left)))
    .map((thread) => ({
      environmentId: thread.environmentId,
      threadId: thread.id,
      title: thread.title,
      detail: [machines.get(thread.environmentId), relativeTime(activeAt(thread))]
        .filter(Boolean)
        .join(" · "),
    }));
}

export function detailActionBar(
  control: PullRequestActionsControl,
  draft: { readonly ready: boolean; readonly comments: number },
): DetailState["bar"] {
  const bar = pullRequestActionBarModel(control);
  if (bar === null) return null;
  const t = pullRequestText();
  const { pending } = control;
  const enabled = pending === null && control.blockedReason === null;
  return {
    review: bar.review
      ? { label: reviewButtonLabel(pending === "review", draft.comments), enabled }
      : null,
    approve: bar.approve
      ? { label: t("approve"), enabled: enabled && draft.ready, prominent: bar.merge === null }
      : null,
    merge: bar.merge && {
      label:
        pending === "merge"
          ? t("merge.busy")
          : pending === "update-branch"
            ? t("merge.updating")
            : bar.merge.label,
      enabled,
      menuLabel: t("merge.options"),
      menuTitle: t("merge.method"),
      menu: bar.merge.menu.map((item) => ({
        id: item.id,
        title: item.title,
        subtitle: item.subtitle ?? null,
        checked: item.checked,
        disabled: item.disabled || !enabled,
      })),
    },
  };
}

/** Null when no failed run of an open pull request can run again. */
export function detailRerun(
  control: Pick<PullRequestActionsControl, "pending" | "blockedReason">,
  offered: boolean,
  checks: ChangeRequestChecksSummary,
): DetailState["rerun"] {
  if (!offered || rerunnablePullRequestRuns(checks).length === 0) return null;
  return {
    label: pullRequestText()(control.pending === "rerun" ? "checks.rerunning" : "checks.rerun"),
    enabled: control.pending === null && control.blockedReason === null,
  };
}
