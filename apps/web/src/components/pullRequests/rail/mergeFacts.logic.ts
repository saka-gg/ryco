import type {
  ChangeRequestReviewThread,
  ChangeRequestViewerCapabilities,
  SourceControlChangeRequestDetail,
  SourceControlChangeRequestMergeMethod,
} from "@ryco/contracts";
import {
  changeRequestHostAllowsMerge,
  deriveChangeRequestMergeAction,
  mergeDeleteBranchDefault,
  offeredMergeMethods,
  workflowJobIdFromUrl,
  type MergeMethodOption,
  type ChangeRequestCheck,
  type ChangeRequestChecksSummary,
  type ChangeRequestNextAction,
} from "@ryco/client-runtime/state/pull-request-review";
import {
  canMergeChangeRequests,
  type ChangeRequestHostCapabilities,
  type ChangeRequestUpdateBranchMethod,
} from "@ryco/shared/changeRequestHostCapabilities";
import type { pullRequestsRailMessages } from "@ryco/client-runtime/i18n/messages/pullRequestsRail";

import type { Translator } from "~/i18n";

/** The rail's translator, passed to every derivation that returns text. */
export type RailTranslator = Translator<typeof pullRequestsRailMessages.source>;

/**
 * Pure derivations behind the merge section: the verdict line, the status
 * lines under it, the next-action button and the menu beside it. Kept free of
 * React so every rule (who a block is on, which line a click reveals, that the
 * menu never repeats the button) is unit-tested.
 */

/** One colour vocabulary for every fact on the rail. */
export type FactTone = "success" | "warning" | "danger" | "progress" | "neutral" | "merged";

export type MergeFactsDetail = Pick<
  SourceControlChangeRequestDetail,
  | "state"
  | "isDraft"
  | "author"
  | "baseRefName"
  | "mergeability"
  | "mergeStateStatus"
  | "reviewDecision"
  | "reviewerStates"
  | "reviewers"
  | "autoMerge"
  | "mergedBy"
  | "mergeCapabilities"
  | "deleteBranchOnMerge"
  | "isCrossRepository"
  | "stack"
  | "stackMetadataIncomplete"
>;

export interface MergeFactsInput {
  readonly detail: MergeFactsDetail;
  readonly viewer: ChangeRequestViewerCapabilities | null;
  readonly checks: ChangeRequestChecksSummary;
  readonly nextAction: ChangeRequestNextAction;
  /** Review threads in host order (the reveal order for "next unresolved"). */
  readonly threads: ReadonlyArray<ChangeRequestReviewThread>;
}

// ── Verdict ──────────────────────────────────────────────────────────

export interface MergeVerdict {
  /** "Blocked", "Waiting", "Draft", "Ready to merge", "Lands 3 layers", "Merged", "Closed" … */
  readonly text: string;
  /** Muted owner phrase: "on you", "on @mvogt", "by @sak0a". */
  readonly owner: string | null;
  readonly tone: FactTone;
  /** Shown only when no status line explains the block (branch rules, permissions). */
  readonly reason: string | null;
}

function ownerOf(
  login: string | null | undefined,
  viewer: string | null,
  t: RailTranslator,
): string | null {
  if (!login) return null;
  return login === viewer ? t("owner.you") : t("owner.login", { login });
}

function listOwners(
  logins: ReadonlyArray<string>,
  viewer: string | null,
  t: RailTranslator,
): string | null {
  if (logins.length === 0) return null;
  if (viewer !== null && logins.includes(viewer)) return t("owner.you");
  const [first = "", ...rest] = logins;
  return rest.length > 0
    ? t("owner.loginAndOthers", { login: first, count: rest.length })
    : t("owner.login", { login: first });
}

function requestedReviewers(detail: MergeFactsDetail): ReadonlyArray<string> {
  const requested = (detail.reviewerStates ?? [])
    .filter((reviewer) => reviewer.state === "requested")
    .map((reviewer) => reviewer.login);
  return requested.length > 0 ? requested : (detail.reviewers ?? []);
}

/** Open layers a merge of this pull request lands (itself included). */
export function stackMergeCount(detail: Pick<MergeFactsDetail, "stack">): number {
  const stack = detail.stack;
  if (!stack) return 1;
  return stack.entries.filter(
    (entry) => entry.position <= stack.position && entry.state !== "merged",
  ).length;
}

/**
 * The verdict names the state of the merge and who it waits on. Specific
 * blockers (failing checks, requested changes, conflicts, a stale base) are
 * the status lines' job, so the verdict says "Blocked" rather than repeating
 * the line beneath it.
 */
export function deriveMergeVerdict(input: MergeFactsInput, t: RailTranslator): MergeVerdict {
  const { detail, viewer, nextAction } = input;
  const viewerLogin = viewer?.login ?? null;
  const authorOwner = ownerOf(detail.author, viewerLogin, t);
  const base = { owner: null, reason: null } as const;
  switch (nextAction.kind) {
    case "merged":
      return {
        ...base,
        text: t("verdict.merged"),
        owner: detail.mergedBy
          ? detail.mergedBy === viewerLogin
            ? t("owner.byYou")
            : t("owner.byLogin", { login: detail.mergedBy })
          : null,
        tone: "merged",
      };
    case "closed":
      return { ...base, text: t("verdict.closed"), tone: "neutral" };
    case "resolve-conflicts":
    case "update-branch":
      return { ...base, text: t("verdict.blocked"), owner: authorOwner, tone: "danger" };
    case "mark-ready":
      return { ...base, text: t("verdict.draft"), owner: authorOwner, tone: "neutral" };
    case "fix-checks":
    case "changes-requested":
      return nextAction.blocking
        ? { ...base, text: t("verdict.blocked"), owner: authorOwner, tone: "danger" }
        : {
            ...base,
            text: t("verdict.readyToMerge"),
            owner: viewer?.canMerge ? t("owner.you") : null,
            tone: "warning",
          };
    case "checks-running":
      return { ...base, text: t("verdict.waiting"), owner: t("owner.checks"), tone: "progress" };
    case "awaiting-review":
      return {
        ...base,
        text: t("verdict.waiting"),
        owner: listOwners(requestedReviewers(detail), viewerLogin, t) ?? t("owner.review"),
        tone: "neutral",
      };
    case "auto-merge-pending":
      return { ...base, text: t("verdict.mergesWhenGreen"), tone: "progress" };
    case "merge":
    case "merge-stack": {
      if (nextAction.blocking) {
        return {
          ...base,
          text: t("verdict.blocked"),
          tone: nextAction.tone === "danger" ? "danger" : "warning",
          reason: nextAction.reason ?? null,
        };
      }
      const count = stackMergeCount(detail);
      return {
        ...base,
        text:
          nextAction.kind === "merge-stack"
            ? t("verdict.landsLayers", { count })
            : t("verdict.readyToMerge"),
        owner: nextAction.viewerCanAct ? t("owner.you") : null,
        tone: nextAction.tone === "progress" ? "progress" : "success",
        reason: nextAction.tone === "progress" ? (nextAction.reason ?? null) : null,
      };
    }
  }
}

// ── Status lines ─────────────────────────────────────────────────────

export type MergeStatusLineKey = "checks" | "reviews" | "conversations" | "branch";

export type MergeStatusLineTarget =
  | { readonly kind: "job"; readonly jobId: string }
  | { readonly kind: "checks" }
  | { readonly kind: "thread"; readonly threadId: string };

/** The hover ghost on a line: an agent fix, or the branch update itself. */
export interface MergeStatusLineFix {
  readonly kind: "fix-check" | "resolve-conflicts" | "update-branch";
  /** "Fix" for an agent fix, "Update" for the branch update. */
  readonly label: string;
}

export interface MergeStatusLine {
  readonly key: MergeStatusLineKey;
  readonly tone: FactTone;
  readonly text: string;
  /** Right-aligned muted detail (`8/9`, a login). */
  readonly meta: string | null;
  readonly target: MergeStatusLineTarget | null;
  readonly fix: MergeStatusLineFix | null;
  /**
   * Muted word after the text when the host's required checks change what the
   * line means: the failing check is "Required" (it blocks), or every failing
   * or running check is "Optional" (the merge need not wait). Absent when the
   * host does not say which checks are required.
   */
  readonly note?: string;
}

/** The workflow job a check run links to (Actions `…/job/2`, GitLab `…/-/jobs/2`). */
export function checkJobId(check: Pick<ChangeRequestCheck, "url" | "kind">): string | null {
  return check.kind === "check-run" ? workflowJobIdFromUrl(check.url) : null;
}

function checksTarget(check: ChangeRequestCheck | undefined): MergeStatusLineTarget {
  const jobId = check ? checkJobId(check) : null;
  return jobId ? { kind: "job", jobId } : { kind: "checks" };
}

/** Every check listed is one the host says is optional (none unknown). */
function allOptional(
  checks: ChangeRequestChecksSummary,
  listed: ReadonlyArray<ChangeRequestCheck>,
): boolean {
  return checks.requiredKnown && listed.every((check) => check.required === false);
}

/**
 * @param hostAllowsMerge The host lets the merge through now. Only then may a
 *   line call checks "Optional": a rollup lists only checks that reported, so
 *   a required check the host still expects is absent from it, and a merge
 *   the host blocks may be waiting on exactly that.
 */
function checksLine(
  checks: ChangeRequestChecksSummary,
  hostAllowsMerge: boolean,
  t: RailTranslator,
): MergeStatusLine {
  const total = checks.counts.total;
  const settled = checks.checks.filter((check) => check.group !== "running").length;
  const passed = checks.groups.completed.length + checks.groups.skipped.length;
  switch (checks.overall) {
    case "failing": {
      // A required failure is the blocker, so the line names it (and its peers) alone;
      // the optional ones stay in the count and on the Checks tab.
      const required = checks.failingRequired.length > 0;
      const optional = !required && hostAllowsMerge && allOptional(checks, checks.failing);
      const [worst, ...others] = required ? checks.failingRequired : checks.failing;
      return {
        key: "checks",
        tone: optional ? "warning" : "danger",
        text: worst
          ? others.length > 0
            ? `${worst.label} +${others.length}`
            : worst.label
          : t("line.checksFailing"),
        meta: `${passed}/${total}`,
        target: checksTarget(worst),
        fix: { kind: "fix-check", label: t("line.fix") },
        ...(required ? { note: t("line.required") } : optional ? { note: t("line.optional") } : {}),
      };
    }
    case "pending": {
      const running = checks.groups.running;
      return {
        key: "checks",
        tone: "progress",
        text: t("line.checksRunning", { count: running.length }),
        meta: `${settled}/${total}`,
        target: checksTarget(running.find((check) => check.required === true) ?? running[0]),
        fix: null,
        // Only optional checks still run: the merge does not wait on them.
        ...(hostAllowsMerge && allOptional(checks, running) ? { note: t("line.optional") } : {}),
      };
    }
    case "passing":
      return {
        key: "checks",
        tone: "success",
        text: t("line.checksPassed"),
        meta: `${total}/${total}`,
        target: { kind: "checks" },
        fix: null,
      };
    case "none":
      return {
        key: "checks",
        tone: "neutral",
        text: t("line.noChecks"),
        meta: null,
        target: null,
        fix: null,
      };
  }
}

function whoMeta(logins: ReadonlyArray<string>): string | null {
  if (logins.length === 0) return null;
  const [first, ...rest] = logins;
  return rest.length > 0 ? `${first} +${rest.length}` : (first ?? null);
}

/** The next unresolved thread, preferring one opened by `preferAuthors`. */
export function nextUnresolvedThread(
  threads: ReadonlyArray<ChangeRequestReviewThread>,
  preferAuthors: ReadonlyArray<string> = [],
): ChangeRequestReviewThread | null {
  const unresolved = threads.filter((thread) => !thread.isResolved);
  const preferred = unresolved.find((thread) =>
    preferAuthors.includes(thread.comments[0]?.author.login ?? ""),
  );
  return preferred ?? unresolved[0] ?? null;
}

function reviewsLine(input: MergeFactsInput, t: RailTranslator): MergeStatusLine | null {
  const { detail, nextAction, threads } = input;
  const states = detail.reviewerStates ?? [];
  const requesters = states
    .filter((reviewer) => reviewer.state === "changes_requested")
    .map((reviewer) => reviewer.login);
  if (detail.reviewDecision === "changes_requested" || requesters.length > 0) {
    const thread = nextUnresolvedThread(threads, requesters);
    return {
      key: "reviews",
      tone: "danger",
      text: t("line.changesRequested"),
      meta: whoMeta(requesters),
      target: thread ? { kind: "thread", threadId: thread.id } : null,
      fix: null,
    };
  }
  const approvers = states
    .filter((reviewer) => reviewer.state === "approved")
    .map((reviewer) => reviewer.login);
  if (detail.reviewDecision === "approved" || approvers.length > 0) {
    return {
      key: "reviews",
      tone: "success",
      text: t("line.approved"),
      meta: whoMeta(approvers),
      target: null,
      fix: null,
    };
  }
  const requested = requestedReviewers(detail);
  if (detail.reviewDecision === "review_required" || requested.length > 0) {
    return {
      key: "reviews",
      tone: "neutral",
      text: t("line.reviewRequired"),
      // The verdict already names who it waits on while awaiting review.
      meta: nextAction.kind === "awaiting-review" ? null : whoMeta(requested),
      target: null,
      fix: null,
    };
  }
  return null;
}

function conversationsLine(threads: ReadonlyArray<ChangeRequestReviewThread>, t: RailTranslator) {
  if (threads.length === 0) return null;
  const unresolved = threads.filter((thread) => !thread.isResolved);
  const next = unresolved[0];
  if (!next) {
    return {
      key: "conversations",
      tone: "success",
      text: t("line.conversationsResolved"),
      meta: null,
      target: null,
      fix: null,
    } satisfies MergeStatusLine;
  }
  return {
    key: "conversations",
    tone: "warning",
    text: t("line.unresolved", { count: unresolved.length }),
    meta: null,
    target: { kind: "thread", threadId: next.id },
    fix: null,
  } satisfies MergeStatusLine;
}

function branchLine(input: MergeFactsInput, t: RailTranslator): MergeStatusLine {
  // The base branch is already on the masthead's meta line; the line says only how it relates.
  const { detail, viewer } = input;
  if (detail.mergeability === "conflicting" || detail.mergeStateStatus === "dirty") {
    return {
      key: "branch",
      tone: "danger",
      text: t("line.mergeConflicts"),
      meta: null,
      target: null,
      fix: { kind: "resolve-conflicts", label: t("line.fix") },
    };
  }
  if (detail.mergeStateStatus === "behind") {
    return {
      key: "branch",
      tone: "warning",
      text: t("line.branchBehind"),
      meta: null,
      target: null,
      fix:
        viewer?.canUpdateBranch === false
          ? null
          : { kind: "update-branch", label: t("line.update") },
    };
  }
  // A draft keeps reporting its base here: the verdict already reads "Draft".
  return {
    key: "branch",
    tone: "success",
    text: t("line.branchUpToDate"),
    meta: null,
    target: null,
    fix: null,
  };
}

const TONE_RANK: Record<FactTone, number> = {
  danger: 0,
  warning: 1,
  progress: 2,
  neutral: 3,
  success: 4,
  merged: 5,
};

/**
 * Up to four lines (checks, reviews, conversations, branch) for an open
 * change request, most urgent first so the eye lands on what blocks the merge.
 * Closed and merged change requests have none.
 */
export function deriveMergeStatusLines(
  input: MergeFactsInput,
  t: RailTranslator,
  options?: {
    /** The host reports check rollups (default true); without them there is no checks line. */
    readonly checkRollup?: boolean | undefined;
  },
): ReadonlyArray<MergeStatusLine> {
  if (input.detail.state !== "open") return [];
  const lines: MergeStatusLine[] =
    options?.checkRollup === false
      ? []
      : [checksLine(input.checks, changeRequestHostAllowsMerge(input.detail), t)];
  if (input.detail.isDraft !== true) {
    const reviews = reviewsLine(input, t);
    if (reviews) lines.push(reviews);
  }
  const conversations = conversationsLine(input.threads, t);
  if (conversations) lines.push(conversations);
  lines.push(branchLine(input, t));
  return lines
    .map((line, index) => ({ line, index }))
    .toSorted(
      (left, right) =>
        TONE_RANK[left.line.tone] - TONE_RANK[right.line.tone] || left.index - right.index,
    )
    .map(({ line }) => line);
}

// ── Next action button ───────────────────────────────────────────────

export type NextActionCommand =
  | { readonly type: "checkout-worktree" }
  | { readonly type: "update-branch"; readonly method: "merge" | "rebase" }
  | { readonly type: "set-draft"; readonly draft: boolean }
  | { readonly type: "reveal-job"; readonly jobId: string }
  | { readonly type: "open-checks" }
  | { readonly type: "open-files" }
  | { readonly type: "reveal-thread"; readonly threadId: string }
  | { readonly type: "request-review" }
  | { readonly type: "enable-auto-merge" }
  | { readonly type: "disable-auto-merge" }
  | { readonly type: "merge" }
  | { readonly type: "merge-stack" }
  | { readonly type: "delete-branch" }
  | { readonly type: "reopen" }
  | { readonly type: "resolve-with-agent" }
  | { readonly type: "close" };

export interface NextActionButtonSpec {
  readonly label: string;
  /** Filled (neutral primary) when the step is the viewer's; outline when it is someone else's. */
  readonly variant: "filled" | "outline";
  readonly command: NextActionCommand;
  readonly disabledReason: string | null;
}

function filledWhen(canAct: boolean): "filled" | "outline" {
  return canAct ? "filled" : "outline";
}

/**
 * The merge a change request would get right now: through the stack when
 * open layers below land with it (so a lower layer that cannot land blocks
 * it), else this pull request alone.
 */
function mergeActionFor(input: MergeFactsInput): ChangeRequestNextAction {
  const { nextAction } = input;
  return nextAction.kind === "merge" || nextAction.kind === "merge-stack"
    ? nextAction
    : deriveChangeRequestMergeAction(input.detail, { viewer: input.viewer });
}

function mergeButton(
  detail: MergeFactsDetail,
  action: ChangeRequestNextAction,
  method: SourceControlChangeRequestMergeMethod,
  t: RailTranslator,
): NextActionButtonSpec {
  const disabledReason = action.blocking ? (action.reason ?? t("action.cannotMergeYet")) : null;
  return action.kind === "merge-stack"
    ? {
        label: t("action.mergeStack", { count: stackMergeCount(detail) }),
        variant: "filled",
        command: { type: "merge-stack" },
        disabledReason,
      }
    : {
        label: t(`mergeMethod.action.${method}`),
        variant: "filled",
        command: { type: "merge" },
        disabledReason,
      };
}

/**
 * The single button for the next step (SPEC §6 table). Returns null when the
 * change request offers no step at all (a merged branch the host already
 * deleted, a closed request the viewer cannot reopen).
 */
export function deriveNextActionButton(
  input: MergeFactsInput & {
    readonly method: SourceControlChangeRequestMergeMethod;
    /** How "Update branch" updates (`preferredUpdateBranchMethod`; default merge). */
    readonly updateBranchMethod?: ChangeRequestUpdateBranchMethod | null | undefined;
  },
  t: RailTranslator,
): NextActionButtonSpec | null {
  const { detail, viewer, nextAction, checks, threads, method } = input;
  const canAct = nextAction.viewerCanAct;
  switch (nextAction.kind) {
    case "resolve-conflicts":
      return {
        label: t("action.checkOutToResolve"),
        variant: filledWhen(canAct),
        command: { type: "checkout-worktree" },
        disabledReason: null,
      };
    case "update-branch": {
      const updateMethod = input.updateBranchMethod ?? "merge";
      return {
        label: updateMethod === "rebase" ? t("action.updateWithRebase") : t("action.updateBranch"),
        variant: filledWhen(canAct),
        command: { type: "update-branch", method: updateMethod },
        disabledReason: canAct ? null : t("action.noPermissionUpdateBranch"),
      };
    }
    case "mark-ready":
      return {
        label: t("action.markReady"),
        variant: filledWhen(canAct),
        command: { type: "set-draft", draft: false },
        disabledReason: canAct ? null : t("action.onlyAuthorMarkReady"),
      };
    case "fix-checks": {
      const worst = checks.failing[0];
      const jobId = worst ? checkJobId(worst) : null;
      return {
        label: t("action.viewFailingCheck"),
        variant: "filled",
        command: jobId ? { type: "reveal-job", jobId } : { type: "open-checks" },
        disabledReason: null,
      };
    }
    case "checks-running":
      // Checks the host does not wait for: the step is the merge itself.
      if (!nextAction.blocking) return mergeButton(detail, mergeActionFor(input), method, t);
      return {
        label: t("action.mergeWhenReady"),
        variant: "outline",
        command: { type: "enable-auto-merge" },
        disabledReason: canAct ? null : t("action.autoMergeUnavailable"),
      };
    case "changes-requested": {
      if (viewer?.isAuthor) {
        const requesters = (detail.reviewerStates ?? [])
          .filter((reviewer) => reviewer.state === "changes_requested")
          .map((reviewer) => reviewer.login);
        const thread = nextUnresolvedThread(threads, requesters);
        return {
          label: t("action.viewRequestedChanges"),
          variant: "filled",
          command: thread ? { type: "reveal-thread", threadId: thread.id } : { type: "open-files" },
          disabledReason: null,
        };
      }
      return {
        label: t("action.reviewAgain"),
        variant: "outline",
        command: { type: "open-files" },
        disabledReason: null,
      };
    }
    case "awaiting-review":
      if (canAct) {
        return {
          label: t("action.startReview"),
          variant: "filled",
          command: { type: "open-files" },
          disabledReason: null,
        };
      }
      return {
        label: t("action.requestReview"),
        variant: "outline",
        command: { type: "request-review" },
        disabledReason: viewer?.canUpdate === false ? t("action.cannotRequestReviewers") : null,
      };
    case "auto-merge-pending":
      return {
        label: t("action.cancelAutoMerge"),
        variant: "outline",
        command: { type: "disable-auto-merge" },
        disabledReason: canAct ? null : t("action.cannotChangeAutoMerge"),
      };
    case "merged":
      if (detail.deleteBranchOnMerge === true || detail.isCrossRepository === true) return null;
      if (viewer !== null && !viewer.canUpdate) return null;
      return {
        label: t("action.deleteBranch"),
        variant: "outline",
        command: { type: "delete-branch" },
        disabledReason: null,
      };
    case "closed":
      if (!canAct) return null;
      return {
        label: t("action.reopen"),
        variant: "outline",
        command: { type: "reopen" },
        disabledReason: null,
      };
    case "merge":
    case "merge-stack":
      return mergeButton(detail, nextAction, method, t);
  }
}

// ── Next action menu ─────────────────────────────────────────────────

export interface NextActionMenuItem {
  readonly command: NextActionCommand;
  readonly label: string;
  readonly hint: string | null;
  readonly destructive: boolean;
}

export interface NextActionMenuModel {
  /** Merge method radio (open change requests on hosts that report capabilities). */
  readonly methods: ReadonlyArray<MergeMethodOption> | null;
  /** "Delete branch after merge" checkbox; null when it does not apply. */
  readonly deleteBranchDefault: boolean | null;
  readonly items: ReadonlyArray<NextActionMenuItem>;
}

/**
 * The host implements what `command` does. Navigation always works; every
 * other step needs its capability (the button and menu hide the rest).
 */
export function hostSupportsCommand(
  command: NextActionCommand,
  capabilities: ChangeRequestHostCapabilities,
): boolean {
  switch (command.type) {
    case "reveal-job":
    case "open-checks":
    case "open-files":
    case "reveal-thread":
      return true;
    case "checkout-worktree":
    case "resolve-with-agent":
      return capabilities.checkout;
    case "update-branch":
      return (
        capabilities.lifecycle.has("update-branch") &&
        capabilities.updateBranchMethods.has(command.method)
      );
    case "set-draft":
      return capabilities.lifecycle.has("set-draft");
    case "request-review":
      return capabilities.lifecycle.has("reviewers");
    case "enable-auto-merge":
    case "disable-auto-merge":
      return capabilities.lifecycle.has("auto-merge");
    case "merge":
      return canMergeChangeRequests(capabilities);
    case "merge-stack":
      return capabilities.stacks && canMergeChangeRequests(capabilities);
    case "delete-branch":
      return capabilities.lifecycle.has("delete-branch");
    case "reopen":
      return capabilities.lifecycle.has("reopen");
    case "close":
      return capabilities.lifecycle.has("close");
  }
}

export function sameCommand(left: NextActionCommand, right: NextActionCommand): boolean {
  if (left.type !== right.type) return false;
  if (left.type === "update-branch" && right.type === "update-branch") {
    return left.method === right.method;
  }
  if (left.type === "set-draft" && right.type === "set-draft") return left.draft === right.draft;
  return true;
}

/**
 * Why a merge the host allows is offered past a step that is still open
 * (the menu item's hint).
 */
function mergePastHint(kind: ChangeRequestNextAction["kind"], t: RailTranslator): string | null {
  switch (kind) {
    case "fix-checks":
      return t("menu.mergePast.fixChecks");
    case "changes-requested":
      return t("menu.mergePast.changesRequested");
    case "awaiting-review":
      return t("menu.mergePast.awaitingReview");
    default:
      return null;
  }
}

/**
 * The menu beside the button: merge method, delete-branch, then the other
 * lifecycle steps. It never offers what the button already does. When the
 * host already allows the merge but the button points at a step that is
 * still open (a failing optional check, a review it does not require), the
 * merge is offered here, so a change request read as "Ready to merge" can be.
 */
export function deriveNextActionMenu(
  input: MergeFactsInput & {
    readonly button: NextActionButtonSpec | null;
    /** The merge method the merge item and button use. */
    readonly method: SourceControlChangeRequestMergeMethod;
    /** What the host implements; steps it cannot take are left out. */
    readonly capabilities: ChangeRequestHostCapabilities;
    /** Agent hand-offs can open a thread. */
    readonly agentsAvailable: boolean;
  },
  t: RailTranslator,
): NextActionMenuModel {
  const { detail, viewer, nextAction, button, capabilities } = input;
  if (detail.state !== "open") {
    return { methods: null, deleteBranchDefault: null, items: [] };
  }
  const canUpdate = viewer?.canUpdate ?? true;
  const items: NextActionMenuItem[] = [];
  const add = (command: NextActionCommand, label: string, hint: string | null = null) => {
    if (button && sameCommand(button.command, command)) return;
    if (!hostSupportsCommand(command, capabilities)) return;
    items.push({ command, label, hint, destructive: command.type === "close" });
  };

  if (nextAction.kind === "resolve-conflicts" && input.agentsAvailable) {
    add({ type: "resolve-with-agent" }, t("menu.resolveWithAgent"));
  }
  if (!nextAction.blocking) {
    const merge = mergeActionFor(input);
    // A stack merge goes through "Merge stack through…" below, which names every layer.
    if (merge.kind === "merge" && !merge.blocking) {
      add(
        { type: "merge" },
        t(`mergeMethod.action.${input.method}`),
        mergePastHint(nextAction.kind, t),
      );
    }
  }
  if (detail.autoMerge) {
    if (viewer?.canDisableAutoMerge ?? true)
      add({ type: "disable-auto-merge" }, t("action.cancelAutoMerge"));
  } else if (
    (viewer?.canEnableAutoMerge ?? false) &&
    nextAction.blocking &&
    nextAction.kind !== "merged" &&
    nextAction.kind !== "closed"
  ) {
    add({ type: "enable-auto-merge" }, t("action.mergeWhenReady"), t("menu.mergeWhenReadyHint"));
  }
  if (detail.mergeStateStatus === "behind" && (viewer?.canUpdateBranch ?? true)) {
    add(
      { type: "update-branch", method: "merge" },
      t("action.updateBranch"),
      t("menu.updateBranchHint", { base: detail.baseRefName }),
    );
    add(
      { type: "update-branch", method: "rebase" },
      t("action.updateWithRebase"),
      t("menu.rebaseHint", { base: detail.baseRefName }),
    );
  }
  if (
    detail.stack &&
    detail.stack.entries.length > 1 &&
    detail.stackMetadataIncomplete !== true &&
    (viewer?.canMerge ?? true)
  ) {
    add({ type: "merge-stack" }, t("menu.mergeStackThrough"));
  }
  if (canUpdate) {
    add(
      { type: "set-draft", draft: !(detail.isDraft === true) },
      detail.isDraft === true ? t("action.markReady") : t("menu.convertToDraft"),
    );
    add({ type: "close" }, t("menu.closePullRequest"));
  }

  const mergeRelevant = (viewer?.canMerge ?? true) && canMergeChangeRequests(capabilities);
  return {
    methods: mergeRelevant ? offeredMergeMethods(detail, capabilities.merge.methods) : null,
    deleteBranchDefault: mergeRelevant ? mergeDeleteBranchDefault(detail, capabilities) : null,
    items,
  };
}
