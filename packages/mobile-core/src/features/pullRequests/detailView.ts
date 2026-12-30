import { i18n } from "@ryco/client-runtime/i18n";
import { pullRequestsChangesMessages } from "@ryco/client-runtime/i18n/messages/pullRequestsChanges";
import {
  buildWebReviewLink,
  EMPTY_REVIEW_DRAFT,
  derivePullRequestsCapabilities,
  derivePullRequestSelectionChecks,
  derivePullRequestSelectionNextAction,
  selectScopedReviewDraft,
  type ReviewDraft,
} from "@ryco/client-runtime/state/pull-request-review";
import {
  selectBootstrapCompleteForEnvironment,
  useStore,
} from "@ryco/client-runtime/state/threads";
import type {
  ChangeRequestActivity,
  ChangeRequestReviewEvent,
  SourceControlChangeRequestDetail,
  SourceControlChangeRequestMergeMethod,
} from "@ryco/contracts";
import { EnvironmentId, ProjectId } from "@ryco/contracts/base-schemas";
import { resolveChangeRequestPresentationForKind } from "@ryco/shared/sourceControl";

import { createCell, derived, every, subscribeAll } from "../../bridge/source.ts";
import { mobileHostedConnectionsStore } from "../../connection/hostedConnectionCoordinator.ts";
import { getMobileHostedConfig } from "../../hostedHub/runtimeConfig.ts";
import { offlineReviewsSnapshot, type SavedReviewEntry } from "../../persistence/offlineReviews.ts";
import { createMobileQueryReader } from "../../persistence/mobileQueryReader.ts";
import type { PhoneCore } from "../../runtime.ts";
import type { Workspace, workspaceSource } from "../chats/sources.ts";
import { createCompletions } from "./completions.ts";
import type { pullRequestsContract } from "./contract.ts";
import {
  commitHeader,
  detailActionBar,
  detailChecks,
  detailHeader,
  detailPeople,
  detailRerun,
  detailRowOf,
  detailStack,
  filesProgress,
  linkedChats,
  withGuideSections,
  type DetailValue,
  type FileRules,
  type ThreadRules,
} from "./detailPresentation.ts";
import {
  labelItem,
  openSheetFor,
  personItem,
  pickerRows,
  sheetState,
  type OpenSheet,
  type PickerAnswer,
  type SheetKind,
} from "./detailSheet.ts";
import { fileValue, type FileMemo, type FileValue } from "./filePresentation.ts";
import type { DiffAnchor } from "../review/model/diffDocument.ts";
import { linesLabel } from "../review/lineWords.ts";
import { diffExcerpt, onSideOf } from "../review/model/diffDocument.ts";
import {
  createCommentCounts,
  createStrayDrafts,
  draftTarget as targetOfDraft,
  reviewConfirmation,
} from "./lineComments.ts";
import {
  canMarkPullRequestFilesViewed,
  canRerunPullRequestChecks,
  pullRequestThreadActions,
  rerunnablePullRequestRuns,
  shownPullRequestActionSheet,
} from "./model/pullRequestActionsModel.ts";
import { pullRequestLiveChecksIntervalMs } from "./model/pullRequestCheckRingModel.ts";
import {
  freshnessNoticeText,
  pullRequestReadNotice,
  READ_NOTICE_ACTION,
  reviewButtonLabel,
  reviewPositionNotice,
  savedAtLabel,
  updateBranchConfirmation,
} from "./model/pullRequestConfirmations.ts";
import {
  derivePullRequestDetailItems,
  derivePullRequestHeader,
  describePullRequestNextStep,
  parsePullRequestNumberParam,
  PULL_REQUEST_DETAIL_TABS,
  type PullRequestDetailItem,
  type PullRequestDetailTab,
} from "./model/pullRequestDetailModel.ts";
import {
  derivePullRequestReviewProgress,
  type PullRequestDiffAnchor,
} from "./model/pullRequestFileReviewModel.ts";
import { offlinePatchActions, offlinePatchHintText } from "./model/offlinePatchModel.ts";
import { splitPullRequestPatch, type PullRequestPatchFile } from "./model/pullRequestDiffModel.ts";
import {
  pullRequestFreshness,
  reviewedRevision,
  seenRevision,
} from "./model/pullRequestFreshness.ts";
import { pullRequestDetailsEdit, pullRequestListEdit } from "./model/pullRequestPeopleModel.ts";
import {
  reviewAnchor,
  reviewFilePositionBlock,
  reviewParamsForDetail,
  reviewPositionBlock,
  reviewTab,
  type ReviewPositionBlock,
  type ReviewRouteParams,
} from "./model/reviewPositionModel.ts";
import {
  pullRequestActionsControl,
  pullRequestReviewDraftControl,
  selectPullRequestReviewDraft,
  type PullRequestActionsControl,
  type PullRequestActionsState,
} from "./pullRequestActions.ts";
import { displayedSavedAt, mismatchedPullRequestHead } from "./pullRequestAnswers.ts";
import {
  followPullRequestDiff,
  inGuideOrder,
  type PullRequestDiffReading,
} from "./pullRequestDiff.ts";
import { followSavedPatch } from "./savedPatch.ts";
import type { PullRequestFilesViewedSnapshot } from "./pullRequestFilesViewed.ts";
import { followSourceControlProvider } from "./sourceControlProvider.ts";
import { hostReason, pullRequestText } from "./presentation.ts";
import { createSync, type ScreenView } from "./view.ts";

type DetailParams = (typeof pullRequestsContract)["topics"]["detail"]["params"]["Type"];
type State = DetailValue["state"];
type Question = (typeof pullRequestsContract)["commands"]["ask"]["payload"]["Type"]["about"];

/** The ages on the rows move on their own. */
const CLOCK_MS = 60_000;

const NO_THREADS: ChangeRequestActivity["reviewThreads"] = [];
const NO_PICKER_ROWS: DetailValue["lists"]["picker"] = [];

const draftText = () => i18n.translator(i18n.getSnapshot(), pullRequestsChangesMessages);

/** The question on screen, with the change exactly as it was when it was asked. */
interface Asked {
  readonly id: number;
  readonly title: string;
  readonly message: string | null;
  readonly confirm: string;
  readonly destructive: boolean;
  readonly run: () => void;
}

export interface PullRequestDetailView extends ScreenView {
  readonly read: () => DetailValue;
  readonly readFile: (path: string, memo: FileMemo) => FileValue;
  readonly commentOnLines: (path: string, from: DiffAnchor, to: DiffAnchor) => void;
  readonly editComment: (commentId: string) => void;
  readonly setViewed: (path: string, viewed: boolean) => Promise<void>;
  /** Keeps the changes on this phone, or removes the copy. */
  readonly keepPatch: (keep: boolean) => Promise<void>;
  /** The file's own patch, as it was read. */
  readonly patchOf: (path: string) => string | null;
  readonly selectTab: (tab: PullRequestDetailTab) => void;
  readonly answerNotice: () => Promise<void>;
  readonly openCurrent: () => void;
  readonly webLink: (
    file: { path: string; anchor: PullRequestDiffAnchor | null } | null,
  ) => string | null;
  readonly openSheet: (kind: SheetKind, threadId: string | null) => void;
  readonly closeSheet: () => void;
  readonly editSheet: (title: string | null, body: string | null) => void;
  readonly selectSheetOption: (id: string) => void;
  readonly setDeleteBranch: (on: boolean) => void;
  readonly searchPicker: (query: string) => void;
  readonly togglePicked: (id: string) => void;
  readonly adoptDraft: () => void;
  readonly submitSheet: (title: string | null, body: string | null) => void;
  readonly ask: (about: Question) => void;
  readonly confirm: (id: number) => void;
  readonly cancelQuestion: () => void;
  readonly selectMergeOption: (id: string) => void;
  readonly resolveThread: (threadId: string, resolved: boolean) => void;
  readonly rerunFailedChecks: () => void;
  readonly complete: ReturnType<typeof createCompletions>;
}

/** The route's own parts, as the shared position rules read them. */
type DraftOwner = {
  readonly [Key in "draftKey" | "draftTarget"]: NonNullable<PullRequestActionsControl[Key]>;
};

const positionOf = (params: DetailParams): ReviewRouteParams =>
  Object.fromEntries(
    Object.entries({
      tab: params.tab,
      commit: params.commit,
      line: params.line,
      side: params.side,
      reviewHead: params.reviewHead,
      reviewBase: params.reviewBase,
      reviewTarget: params.reviewTarget,
    }).filter(([, value]) => value !== null),
  );

/**
 * One pull request's screen, or one of its files': the reads, what may be done
 * with it, and the form over it.
 */
export function openPullRequestDetail(
  core: Pick<PhoneCore, "platform" | "pullRequests" | "preferences" | "savedContent">,
  workspace: ReturnType<typeof workspaceSource>,
  params: DetailParams,
): PullRequestDetailView {
  const { reads, sourceControl, drafts, supervisor, apis, actionStates } = core.pullRequests;
  const { appLifecycle } = core.platform;
  const hidesWhitespace = () =>
    core.preferences.getPreferencesSnapshot().diffHidesWhitespace === true;
  const environmentId = EnvironmentId.make(params.environmentId);
  const projectId = ProjectId.make(params.projectId);
  const number = parsePullRequestNumberParam(params.number);
  const listeners = new Set<() => void>();
  const position = createCell(positionOf(params));
  const fileRoute = params.file !== null;
  const tab = createCell(fileRoute ? "files" : reviewTab(params.tab ?? undefined));
  const actionState = actionStates(JSON.stringify([environmentId, projectId, number]));
  const memory = actionState.cell;
  const sheet = createCell<OpenSheet | null>(null);
  const asked = createCell<Asked | null>(null);
  /** Threads the reader just resolved or reopened, until the host's own answer says the same. */
  const chosenThreads = createCell<ReadonlyMap<string, boolean>>(new Map());
  /** The one of them that is on its way. */
  let sentThread: string | null = null;
  /** What was said before this screen opened over the one that said it. */
  let oldNotice = memory.read().notice;
  /** The form that is on its way, with its text, in case it is closed before the host answers. */
  let sentForm: OpenSheet | null = null;
  let opened = 0;
  let onScreen = true;
  let nowMs = Date.now();
  let shownSavedAt: number | null = null;
  let retriedHead: string | null = null;
  /** The linked position being read again, and whether that read is back. */
  let linked: { readonly key: string; readonly checked: boolean } | null = null;
  let wantsPeople = false;
  /** The linked position whose viewer was read again. */
  let viewerKey: string | null = null;
  /** Whose review was last being written here, as the host said it. */
  let draftOwner: DraftOwner | null = null;

  let closed = false;
  const sync = createSync(
    // A copy still being read or written answers after the screen is gone.
    () => {
      if (!closed) follow();
    },
    () => {
      for (const listener of [...listeners]) listener();
    },
  );
  const deps = { supervisor, isFocused: () => onScreen, onChange: () => sync() };
  const provider = followSourceControlProvider({
    ...deps,
    apis,
    mirror: sourceControl.sourceControlProviderMirror,
  });
  const details = createMobileQueryReader(reads.pullRequestDetailQuery, deps);
  const activities = createMobileQueryReader(reads.pullRequestActivityQuery, deps);
  const people = createMobileQueryReader(reads.pullRequestRepositoryPeopleQuery, deps);
  const labels = createMobileQueryReader(reads.pullRequestRepositoryLabelsQuery, deps);

  const changes = followPullRequestDiff(reads, deps);
  const marks = core.pullRequests.filesViewed(() => sync());
  const saved = followSavedPatch(() => sync());
  const savedFiles = derived(({ patch }: { readonly patch: string }) =>
    inGuideOrder(splitPullRequestPatch(patch)),
  );
  /** The live answers the copies on this phone were last held against. */
  let observed: ReadonlyArray<unknown> = [];

  const checksOf = derived(
    ({ detail }: { readonly detail: SourceControlChangeRequestDetail | null }) =>
      derivePullRequestSelectionChecks(detail, null),
  );
  const nextActionOf = derived(
    (input: {
      readonly detail: SourceControlChangeRequestDetail | null;
      readonly activity: ChangeRequestActivity | null;
      readonly checks: ReturnType<typeof checksOf>;
    }) => derivePullRequestSelectionNextAction(input.detail, input.activity, input.checks),
  );

  const projectOf = () =>
    workspace
      .read()
      .projects.find(
        (project) => project.environmentId === environmentId && project.id === projectId,
      );
  /**
   * Its checkout. After a start, and until its machine has answered, only the copy on this phone
   * knows it.
   */
  function cwdOf(): string | null {
    const project = projectOf();
    if (project !== undefined) return project.cwd;
    if (selectBootstrapCompleteForEnvironment(useStore.getState(), environmentId)) return null;
    return (
      offlineReviewsSnapshot().entries.find(
        (entry) =>
          entry.environmentId === environmentId &&
          entry.projectId === projectId &&
          entry.number === number,
      )?.cwd ?? null
    );
  }
  const commitOf = () => (tab.read() === "files" ? position.read().commit : undefined);

  type Environment = Workspace["environments"][number] | undefined;
  const isAway = (environment: Environment) =>
    environment !== undefined &&
    environment.connectionState !== "connected" &&
    environment.connectionState !== "read-only";
  /** A machine that is gone for good can count as coming back for as long as it is asked. */
  const reachOf = (environment: Environment) =>
    isAway(environment) ? "offline" : environment?.connectionState;

  const roleOf = (environment: Environment) =>
    environment?.role ??
    (isAway(environment) ? core.savedContent.roleOf(environmentId) : undefined);

  /** The copy on this phone, while its machine cannot be asked. */
  function readableCopy(
    environment: Environment,
    cwd: string | null,
    detail: SourceControlChangeRequestDetail | null,
    activity: ChangeRequestActivity | null,
  ): SavedReviewEntry | null {
    if (!isAway(environment) || cwd === null || number === null) return null;
    const { entry, readable } = offlinePatchActions(
      {
        scope: { environmentId, projectId, cwd, number },
        role: roleOf(environment),
        connectionState: "offline",
        pullRequest: {
          detail: { data: detail },
          activity: { data: activity },
          freshness: { state: "failed" },
        },
        diff: { current: false, patch: null, status: "error", files: null },
        revisionAccepted: false,
      },
      saved.storage(),
    );
    return readable ? entry : null;
  }

  /** The place a screen was opened at is in the copy's own revision. */
  function opensCopy(copy: SavedReviewEntry | null): boolean {
    const { reviewHead, reviewBase, reviewTarget, commit } = position.read();
    return (
      copy !== null &&
      commit === undefined &&
      reviewHead === copy.headSha &&
      (reviewBase === undefined || reviewBase === copy.baseSha) &&
      (reviewTarget === undefined || reviewTarget === copy.baseRefName)
    );
  }

  /** The host's changes, or the copy on this phone while there are none. */
  function shownDiff({ copy }: Pick<Snapshot, "copy">): PullRequestDiffReading {
    const live = changes.read();
    if (live.files !== null || copy === null || commitOf()) return live;
    const patch = saved.read()?.patch ?? null;
    return {
      status: patch === null ? "loading" : "ready",
      files: patch === null ? null : savedFiles({ patch }),
      patch,
      error: null,
      current: false,
      stillCurrent: () => false,
    };
  }

  const offlineActions = (now: Snapshot, diff: PullRequestDiffReading) =>
    offlinePatchActions(
      {
        scope: { environmentId, projectId, cwd: now.cwd ?? "", number: number ?? 0 },
        role: roleOf(now.environment),
        connectionState: reachOf(now.environment),
        pullRequest: now,
        diff,
        revisionAccepted: now.control.revisionChange === null,
      },
      saved.storage(),
    );

  function offlineCopy(now: Snapshot, diff: PullRequestDiffReading): State["offline"] {
    if (tab.read() !== "files" || commitOf() || now.block !== null) return null;
    const { entry, canSave, hint } = offlineActions(now, diff);
    const t = pullRequestText();
    const enabled = !saved.isChanging();
    if (entry !== null) {
      const away = isAway(now.environment);
      return {
        text: t(away && now.copy !== null ? "offline.reading" : "offline.saved", {
          time: savedAtLabel(entry.savedAt),
        }),
        saved: true,
        // Without the machine there is no way to have it again.
        action: away ? null : { label: t("offline.remove"), keeps: false, enabled },
      };
    }
    if (canSave === null) {
      return hint && { text: offlinePatchHintText(hint), saved: false, action: null };
    }
    return {
      text: t("offline.offer"),
      saved: false,
      action: { label: t(enabled ? "offline.save" : "offline.saving"), keeps: true, enabled },
    };
  }

  /** Everything the screen and its changes are decided from, as it is now. */
  function snapshot() {
    const project = projectOf();
    const cwd = cwdOf();
    const environment = workspace
      .read()
      .environments.find((entry) => entry.environmentId === environmentId);
    const host = provider.read();
    const capabilities = derivePullRequestsCapabilities(host);
    const detail = details.read();
    const activity = activities.read();
    const answer = pullRequestFreshness({ provider: host?.kind ?? null, number, detail, activity });
    const freshness = { ...answer, savedAt: displayedSavedAt(answer, shownSavedAt) };
    const checks = checksOf({ detail: detail.data });
    const nextAction = nextActionOf({ detail: detail.data, activity: activity.data, checks });
    const copy = readableCopy(environment, cwd, detail.data, activity.data);
    const block = opensCopy(copy) ? null : blockOf(detail, capabilities.commitDiffs, cwd);
    const readsStillCurrent = () =>
      freshness.state === "current" &&
      detail.data !== null &&
      activity.data !== null &&
      reads.pullRequestReadsStillCurrent({
        environmentId,
        cwd,
        number,
        detail: detail.data,
        activity: activity.data,
        session: detail.liveSession ?? null,
      });
    const control = pullRequestActionsControl(
      {
        projectId,
        environmentId,
        cwd,
        number,
        detail: detail.data,
        activity: activity.data,
        freshness,
        readsStillCurrent,
        nextAction,
        capabilities,
        // A linked commit is not the pull request the actions are for.
        mutationReady: !block && !commitOf() && environment?.mutationReady === true,
        role: environment?.role,
        // A review the viewer started on the host only counts where the host reports it.
        hostPendingComments: capabilities.submitReview.pendingReview
          ? (activity.data?.pendingReview?.commentsCount ?? 0)
          : 0,
      },
      memory.read(),
      (change) => memory.write({ ...memory.read(), ...change }),
      {
        drafts,
        readClient: (id) => supervisor.read(id)?.client ?? null,
        readConnection: (id) => supervisor.read(id),
        refreshReads: reads.refreshPullRequestReads,
      },
    );
    // Reading again what is already on screen from this connection. Nothing is
    // sent meanwhile, but nothing is taken off the screen for that second either.
    const rechecking =
      !block &&
      !commitOf() &&
      environment?.mutationReady === true &&
      freshness.state === "checking" &&
      freshness.savedAt === null &&
      detail.fromCurrentSession &&
      activity.fromCurrentSession &&
      detail.data !== null &&
      activity.data !== null &&
      control.revisionChange === null;
    return {
      rechecking,
      readsStillCurrent,
      offering: control.blockedReason === null || rechecking,
      project,
      cwd,
      environment,
      host,
      capabilities,
      detail,
      activity,
      freshness,
      checks,
      nextAction,
      block,
      control,
      copy,
    };
  }
  type Snapshot = ReturnType<typeof snapshot>;

  /** Whose review the reader writes, also while the same revision is read again. */
  const ownerOf = ({ control, rechecking }: Snapshot): DraftOwner | null =>
    control.draftKey !== null && control.draftTarget !== null
      ? { draftKey: control.draftKey, draftTarget: control.draftTarget }
      : rechecking
        ? draftOwner
        : null;
  /** The review on this phone takes comments; null where it does not. */
  function writableDraft(now: Snapshot) {
    const owner = ownerOf(now);
    if (owner === null || !now.capabilities.lineComments) return null;
    const { access, draft } = selectPullRequestReviewDraft(drafts.getState(), owner);
    return access === "ready" ? { ...owner, draft } : null;
  }
  /**
   * The same for a comment whose form is open: what was typed still goes into the review on this
   * phone while the machine is away or another revision is read. It keeps the head it was written
   * on, so it is never sent about other lines.
   */
  function formDraft(now: Snapshot, commentId: string | null) {
    // What is being sent is not changed under it.
    if (commentId !== null && now.control.pending === "review") return null;
    const owner = ownerOf(now) ?? draftOwner;
    if (owner === null) return null;
    const { access, draft } = selectPullRequestReviewDraft(drafts.getState(), owner);
    return access === "ready" ? { ...owner, draft } : null;
  }
  /** Not while the review goes out: what was sent would be left behind as another one. */
  const canEditComments = (now: Snapshot) =>
    now.control.pending !== "review" && writableDraft(now) !== null;
  const canComment = (now: Snapshot, diff: ReturnType<typeof changes.read>) =>
    !commitOf() && diff.current && writableDraft(now) !== null;

  const draftOf = ({ control }: Pick<Snapshot, "control">) =>
    pullRequestReviewDraftControl(
      control,
      selectPullRequestReviewDraft(drafts.getState(), control),
      drafts,
    );

  /**
   * The draft on this phone, also while the same revision is read again: writing
   * goes on for the review on screen, and is stored for it at once. Nothing is
   * sent from here.
   */
  function writtenDraftOf(now: Snapshot) {
    const { control } = now;
    if (control.draftTarget !== null || draftOwner === null) return draftOf(now);
    const owner = { ...control, ...draftOwner, readsStillCurrent: () => true };
    return pullRequestReviewDraftControl(
      owner,
      selectPullRequestReviewDraft(drafts.getState(), owner),
      drafts,
    );
  }

  function followDraftOwner({ control: { draftKey, draftTarget } }: Snapshot) {
    if (draftKey === null || draftTarget === null) return;
    const before = draftOwner;
    draftOwner = { draftKey, draftTarget };
    // Another account's review does not go on with this one's text.
    if (before !== null && before.draftTarget.viewer !== draftTarget.viewer) {
      if (sheet.read()?.kind === "review") restartSheet();
    }
  }

  function followChosenThreads(now: Snapshot) {
    const chosen = chosenThreads.read();
    if (chosen.size === 0) return;
    const { pending, error } = memory.read();
    if (pending === "thread-resolve") return;
    const refused = error === null ? null : sentThread;
    sentThread = null;
    const left = [...chosen].filter(([id, resolved]) => {
      // It did not go out: the row says again what is true, and the message why.
      if (id === refused) return false;
      const thread = now.activity.data?.reviewThreads?.find((entry) => entry.id === id);
      return thread !== undefined && thread.isResolved !== resolved;
    });
    if (left.length !== chosen.size) chosenThreads.write(new Map(left));
  }

  /** The comment in the form was sent with the review, or thrown away. */
  function followEditedComment(now: Snapshot) {
    const id = sheet.read()?.target?.commentId ?? null;
    const review = id === null ? null : writableDraft(now);
    if (review && !review.draft.comments.some((comment) => comment.id === id)) sheet.write(null);
  }

  /** A form closed while it was sent comes back when it was refused: its text is nowhere else. */
  function followSentForm() {
    const { pending, error } = memory.read();
    if (sentForm === null || pending !== null) return;
    const form = sentForm;
    sentForm = null;
    if (error !== null && sheet.read() === null) sheet.write(form);
  }

  function linkKey(cwd: string | null, invalid: boolean): string | null {
    const { reviewHead, reviewBase, reviewTarget } = position.read();
    return reviewHead && !invalid && cwd !== null && number !== null
      ? JSON.stringify([cwd, reviewHead, reviewBase, reviewTarget])
      : null;
  }

  /** Entering a linked position reads it again first, even over a warm detail. */
  function blockOf(
    detail: ReturnType<typeof details.read>,
    commitDiffs: boolean,
    cwd: string | null,
  ): ReviewPositionBlock | null {
    const verdict = reviewPositionBlock({
      params: position.read(),
      number,
      fileRoute,
      detail,
      commitDiffs,
    });
    if (position.read().reviewHead && (cwd === null || number === null)) return "unverified";
    const key = linkKey(cwd, verdict === "invalid");
    return key !== null && !(linked?.key === key && linked.checked) ? "checking" : verdict;
  }

  function followLink(now: Snapshot) {
    const verdict = reviewPositionBlock({
      params: position.read(),
      number,
      fileRoute,
      detail: now.detail,
      commitDiffs: now.capabilities.commitDiffs,
    });
    const key = linkKey(now.cwd, verdict === "invalid");
    // A warm detail may still match the link after the host's account changed.
    // The host may only say later that it can tell who reads.
    const viewer = now.capabilities.activity ? key : null;
    if (viewer !== viewerKey) {
      viewerKey = viewer;
      if (viewer !== null) void now.activity.refetch();
    }
    if (key === (linked?.key ?? null)) return;
    linked = key === null ? null : { key, checked: false };
    if (key === null) return;
    void now.detail.refetch().then(() => {
      if (linked?.key !== key) return;
      linked = { key, checked: true };
      sync();
    });
  }

  /** The changes, and which of them were viewed, are read once somebody looks at them. */
  function followFiles({ cwd, detail, activity, block, capabilities, copy }: Snapshot) {
    const shown = tab.read() === "files" && block === null;
    changes.show({
      environmentId,
      cwd,
      number,
      detail: detail.data,
      commitSha: commitOf(),
      enabled: shown && capabilities.diff,
    });
    saved.show(shown && changes.read().files === null && !commitOf() ? copy : null);
    const headSha = detail.data?.headSha;
    const viewer = activity.data?.viewer?.login;
    const session = activity.liveSession;
    marks.show(
      shown &&
        !commitOf() &&
        capabilities.viewedFiles &&
        cwd !== null &&
        number !== null &&
        headSha &&
        viewer &&
        session
        ? {
            environmentId,
            cwd,
            number,
            headSha,
            baseRefName: detail.data?.baseRefName ?? null,
            baseSha: detail.data?.baseSha ?? null,
            viewer,
            session,
          }
        : null,
    );
  }

  /** What the host says now decides whether the copies on this phone are still of it. */
  function followCopies({ cwd, detail, activity }: Snapshot) {
    const liveDetail = detail.isCurrent ? detail.data : null;
    const liveActivity = activity.isCurrent ? activity.data : null;
    const seen = [cwd, liveDetail, liveActivity];
    if (seen.every((value, index) => value === observed[index])) return;
    observed = seen;
    if (cwd === null || number === null || (liveDetail === null && liveActivity === null)) return;
    saved.observe({
      environmentId,
      cwd,
      number,
      detail: liveDetail ?? undefined,
      activity: liveActivity ?? undefined,
    });
  }

  function follow() {
    const cwd = cwdOf();
    const target = { environmentId, cwd, number };
    provider.show(environmentId, cwd);
    details.show(target, environmentId);
    // A host without activity reads (or one not known yet) is not asked.
    const { activity: enabled } = derivePullRequestsCapabilities(provider.read());
    activities.show({ ...target, enabled }, environmentId);
    const kind = sheet.read()?.kind;
    const repository = { environmentId, cwd };
    people.show(
      { ...repository, enabled: kind === "reviewers" || (wantsPeople && kind !== undefined) },
      environmentId,
    );
    labels.show({ ...repository, enabled: kind === "labels" }, environmentId);

    const now = snapshot();
    shownSavedAt = now.freshness.savedAt;
    const { seen } = memory.read();
    const kept = seenRevision(seen, reviewedRevision(now.detail.data, now.activity.data));
    if (kept !== seen) memory.write({ ...memory.read(), seen: kept });
    const mismatch = mismatchedPullRequestHead({
      ...target,
      freshness: now.freshness,
      detail: now.detail.data,
      activity: now.activity.data,
    });
    if (mismatch !== null && mismatch !== retriedHead) {
      retriedHead = mismatch;
      void now.activity.refetch();
    }
    if (memory.read().notice !== oldNotice) oldNotice = null;
    followLink(now);
    followFiles(now);
    followCopies(now);
    followDraftOwner(now);
    followChosenThreads(now);
    followSentForm();
    followEditedComment(now);
    // A form whose action went away (the pull request was merged) closes, and stays closed.
    if (
      (kind === "review" || kind === "merge") &&
      shownPullRequestActionSheet(kind, now.control) === null
    ) {
      sheet.write(null);
    }
    followChecks(now);
  }

  // ── On screen ───────────────────────────────────────────────────────

  let live: { readonly intervalMs: number; readonly stop: () => void } | null = null;
  const visible = () => onScreen && appLifecycle.isForeground();
  /** A running CI moves on its own while the screen is looked at. */
  function followChecks(now: Pick<Snapshot, "detail" | "checks">) {
    // A question is about the answer on screen: a new one would take it back.
    const intervalMs =
      visible() && asked.read() === null && now.detail.data?.state === "open"
        ? pullRequestLiveChecksIntervalMs(now.checks.overall, now.checks.groups.running.length)
        : null;
    if (intervalMs === (live?.intervalMs ?? null)) return;
    live?.stop();
    live =
      intervalMs === null
        ? null
        : { intervalMs, stop: every(intervalMs)(() => void details.read().refetch()) };
  }

  const refresh = async () => {
    const cwd = cwdOf();
    reads.requestFreshPullRequestDetail({ environmentId, cwd, number });
    await Promise.all([
      details.read().refetch(),
      derivePullRequestsCapabilities(provider.read()).activity ? activities.read().refetch() : null,
      changes.read().status === "waiting" ? null : changes.refetch(),
      marks.refresh(),
    ]);
  };

  let wasVisible = visible();
  let stopClock: (() => void) | null = null;
  const tick = () => {
    nowMs = Date.now();
    sync();
  };
  const followScreen = () => {
    const now = visible();
    if (now === (stopClock !== null)) return;
    stopClock?.();
    stopClock = now ? every(CLOCK_MS)(tick) : null;
    // Back on screen: the account and a pending review are read again too.
    if (now && !wasVisible) void refresh();
    wasVisible = now;
    tick();
  };

  // ── What the screen says ────────────────────────────────────────────

  const itemsOf = derived(
    (input: {
      readonly tab: PullRequestDetailTab;
      readonly commitSha: string | undefined;
      readonly hostName: string;
      readonly detail: SourceControlChangeRequestDetail | null;
      readonly activity: ChangeRequestActivity | null;
      readonly activitySupported: boolean;
      readonly hostKnown: boolean;
      readonly checks: ReturnType<typeof checksOf>;
      readonly diffStatus: ReturnType<typeof changes.read>["status"];
      readonly diffError: string | null;
      readonly files: ReadonlyArray<PullRequestPatchFile> | null;
    }) =>
      derivePullRequestDetailItems({
        ...input,
        header: derivePullRequestHeader(input.detail, null),
        diff: { status: input.diffStatus, error: input.diffError, files: input.files },
      }),
  );
  const progressOf = derived(
    ({
      files,
      viewed,
    }: {
      readonly files: ReadonlyArray<PullRequestPatchFile> | null;
      readonly viewed: PullRequestFilesViewedSnapshot["data"];
    }) => {
      if (files === null || viewed === null) return null;
      const progress = derivePullRequestReviewProgress(
        files.map((file) => file.path),
        viewed,
      );
      return progress.supported ? progress : null;
    },
  );
  const rowsOf = derived(
    ({
      items,
      ...rules
    }: Pick<ThreadRules & FileRules, keyof (ThreadRules & FileRules)> & {
      readonly items: ReadonlyArray<PullRequestDetailItem>;
      readonly nowMs: number;
      readonly language: ReturnType<typeof i18n.getSnapshot>;
    }) => withGuideSections(items).map((item) => detailRowOf(item, rules)),
  );
  const commentCounts = createCommentCounts();
  const strayDrafts = createStrayDrafts();
  const chatsOf = derived(
    (input: {
      readonly workspace: Workspace;
      readonly project: ReturnType<typeof projectOf>;
      readonly number: number | null;
      readonly nowMs: number;
    }) => linkedChats(input),
  );

  function pickerAnswer(kind: SheetKind, detail: SourceControlChangeRequestDetail | null) {
    if (kind === "reviewers") {
      const { data, error } = people.read();
      return {
        items: data?.filter((person) => person.login !== detail?.author).map(personItem) ?? null,
        error: hostReason(error?.message ?? null),
      } satisfies PickerAnswer;
    }
    const { data, error } = labels.read();
    return {
      items: data?.map(labelItem) ?? null,
      error: hostReason(error?.message ?? null),
    } satisfies PickerAnswer;
  }

  function threadRules(now: Snapshot): ThreadRules {
    return {
      threads: now.activity.data?.reviewThreads ?? [],
      capabilities: now.capabilities,
      role: now.environment?.role,
      blocked: !now.offering,
      chosen: chosenThreads.read(),
      busy: now.control.pending !== null || now.control.blockedReason !== null,
    };
  }
  const draftComments = (now: Snapshot): ReviewDraft["comments"] => {
    const owner = commitOf() ? null : ownerOf(now);
    return owner === null
      ? EMPTY_REVIEW_DRAFT.comments
      : selectPullRequestReviewDraft(drafts.getState(), owner).draft.comments;
  };
  /** Marking waits for nothing but the marks of this head, on this connection. */
  function fileRules(now: Snapshot, diff: ReturnType<typeof changes.read>): FileRules {
    const { data, error, pendingPaths } = marks.read();
    const headSha = now.detail.data?.headSha ?? null;
    return {
      progress: progressOf({ files: diff.files, viewed: data }),
      canMark:
        canMarkPullRequestFilesViewed({
          mutationReady: now.environment?.mutationReady === true,
          role: now.environment?.role,
        }) &&
        now.block === null &&
        !commitOf() &&
        now.control.revisionChange === null &&
        now.freshness.state === "current" &&
        diff.current &&
        data !== null &&
        data.headSha === headSha &&
        error === null,
      marking: pendingPaths,
      canOpenCommits: now.capabilities.commitDiffs && headSha !== null,
      comments: commentCounts({
        threads: commitOf() ? NO_THREADS : (now.activity.data?.reviewThreads ?? NO_THREADS),
        drafts: draftComments(now),
        language: i18n.getSnapshot(),
      }),
    };
  }
  const mayWith = (now: Snapshot, threadId: string | null) => {
    const rules = threadRules(now);
    const thread = rules.threads.find((entry) => entry.id === threadId);
    return thread === undefined || rules.blocked
      ? { reply: false, resolve: false }
      : pullRequestThreadActions({ thread, ...rules });
  };

  function webLinkOf(
    { detail }: Pick<Snapshot, "detail">,
    file: { path: string; anchor: PullRequestDiffAnchor | null } | null = null,
  ): string | null {
    // No link without a Hub session of this machine: a local pairing must not
    // put its project, path or revision into one.
    const session = mobileHostedConnectionsStore
      .getState()
      .selectedNodes.find((node) => node.environmentId === environmentId);
    const appUrl = getMobileHostedConfig()?.appUrl;
    if (
      !session?.sessionEstablished ||
      !appUrl ||
      number === null ||
      !detail.isCurrent ||
      !detail.data?.headSha ||
      detail.data.number !== number ||
      !detail.liveSession
    ) {
      return null;
    }
    return buildWebReviewLink(
      {
        environmentId,
        projectId,
        number,
        tab: tab.read(),
        commit: commitOf(),
        ...(file && { file: file.path, ...file.anchor }),
        headSha: detail.data.headSha,
        baseSha: detail.data.baseSha,
        baseRefName: detail.data.baseRefName,
      },
      appUrl,
    );
  }

  function blockedState(now: Snapshot, block = now.block): State["blocked"] {
    const t = pullRequestText();
    if (now.cwd === null || number === null) {
      return {
        title: t("detail.unavailable"),
        detail: t("detail.unavailableDetail"),
        busy: false,
        openCurrentLabel: null,
        retryLabel: null,
      };
    }
    if (block === null) return null;
    const { title, reason } = reviewPositionNotice(block);
    const checking = block === "checking";
    const { savedAt } = now.freshness;
    return {
      title,
      detail:
        savedAt === null ? reason : t("detail.saved", { reason, time: savedAtLabel(savedAt) }),
      busy: checking,
      openCurrentLabel: checking ? null : t("detail.useCurrent"),
      retryLabel: checking ? null : READ_NOTICE_ACTION.retry,
    };
  }

  const readNoticeOf = (now: Snapshot) => {
    const { environment } = now;
    return now.detail.data === null || now.rechecking
      ? null
      : pullRequestReadNotice({
          freshness: now.freshness,
          offlineLabel: isAway(environment) ? (environment?.label ?? null) : null,
          revisionChange: now.control.revisionChange,
        });
  };

  function messageOf(
    { control, rechecking }: Snapshot,
    bar: State["bar"],
    form: OpenSheet | null,
    noticed: boolean,
  ): State["message"] {
    if (control.error !== null && form === null)
      return { text: hostReason(control.error), tone: "danger" };
    if (control.notice !== null && control.notice !== oldNotice)
      return { text: control.notice, tone: "success" };
    // The notice above the pull request says it already.
    return control.blockedReason !== null && bar !== null && !rechecking && !noticed
      ? { text: control.blockedReason, tone: "neutral" }
      : null;
  }

  function read(): DetailValue {
    const now = snapshot();
    const { control, detail, activity, checks, capabilities } = now;
    const data = detail.data;
    const blocked = blockedState(now);
    const hostName = resolveChangeRequestPresentationForKind(
      data?.provider ?? "github",
    ).providerName;
    const header = derivePullRequestHeader(data, null);
    const notice = readNoticeOf(now);
    const draft = now.rechecking ? writtenDraftOf(now) : draftOf(now);
    const commit = commitOf();
    // The actions are the whole pull request's, not a commit's.
    const bar = commit
      ? null
      : detailActionBar(control, {
          ready:
            control.draftKey !== null && control.draftTarget !== null && draft.access === "ready",
          comments: draft.comments,
        });
    const form = sheet.read();
    const picker = form === null ? null : pickerAnswer(form.kind, data);
    const picked =
      form !== null && picker !== null && (form.kind === "reviewers" || form.kind === "labels")
        ? pickerRows(form, picker)
        : NO_PICKER_ROWS;
    const { offering } = now;
    const t = pullRequestText();
    const shownTab = tab.read();
    const diff = shownDiff(now);
    const files = fileRules(now, diff);
    const marksError = hostReason(marks.read().error);
    const pins = reviewParamsForDetail(data);
    const question = asked.read();
    const counts: Readonly<Record<PullRequestDetailTab, number | null>> = {
      conversation: null,
      commits: data?.commits?.length ?? null,
      checks: checks.checks.length,
      files: commit ? null : (data?.changedFiles ?? null),
    };
    return {
      state: {
        title: number === null ? t("detail.title") : `#${number}`,
        blocked,
        notice: notice && {
          text: freshnessNoticeText(notice.savedAt, hostReason(notice.message)),
          action: notice.action && {
            kind: notice.action,
            label: READ_NOTICE_ACTION[notice.action],
          },
        },
        header:
          header &&
          detailHeader({
            header,
            detail: data,
            project: now.project,
            hostName,
            nextStep: describePullRequestNextStep(now.nextAction),
            canCopyWebLink: webLinkOf(now) !== null,
            canEdit: control.edits.edit && offering,
          }),
        loadError: data === null ? hostReason(detail.error?.message ?? null) : null,
        checks: data && detailChecks(checks),
        people:
          data &&
          detailPeople(data, {
            reviewers: control.edits.reviewers && offering,
            labels: control.edits.labels && offering,
          }),
        stack: number === null ? null : detailStack(data, number),
        chatsTitle: t("detail.chats"),
        chats: chatsOf({ workspace: workspace.read(), project: now.project, number, nowMs }),
        tab: shownTab,
        tabs: PULL_REQUEST_DETAIL_TABS.map(({ value, label }) => ({
          tab: value,
          label,
          count: counts[value] || null,
        })),
        commentPrompt:
          shownTab === "conversation" && control.edits.comment && offering
            ? t("detail.commentPrompt")
            : null,
        commit: commitHeader(data, commit),
        revision: pins.reviewHead
          ? {
              head: pins.reviewHead,
              base: pins.reviewBase ?? null,
              target: pins.reviewTarget ?? null,
            }
          : null,
        progress: shownTab === "files" ? filesProgress(files.progress) : null,
        filesNote:
          shownTab === "files" && marksError !== null
            ? t("files.marksFailed", { reason: marksError })
            : null,
        offline: offlineCopy(now, diff),
        rerun: detailRerun(
          control,
          canRerunPullRequestChecks({ detail: data, capabilities, role: now.environment?.role }),
          checks,
        ),
        loading:
          detail.isLoading ||
          (shownTab === "conversation" && activity.isLoading) ||
          diff.status === "loading",
        message: messageOf(now, bar, form, notice !== null),
        bar,
        sheet:
          form === null || picker === null
            ? null
            : sheetState(form, {
                control,
                draft,
                rechecking: now.rechecking,
                canReply: mayWith(now, form.threadId).reply,
                canWrite: formDraft(now, form.target?.commentId ?? null) !== null,
                picker,
                rows: picked.length,
              }),
        confirmation: question && {
          id: question.id,
          title: question.title,
          message: question.message,
          confirm: question.confirm,
          cancel: draftText()("transfer.cancel"),
          destructive: question.destructive,
        },
      },
      lists: {
        rows:
          blocked === null && !fileRoute
            ? [
                ...rowsOf({
                  items: itemsOf({
                    tab: shownTab,
                    commitSha: commit,
                    hostName,
                    detail: data,
                    activity: activity.data,
                    activitySupported: capabilities.activity,
                    hostKnown: now.host !== null,
                    checks,
                    diffStatus: diff.status,
                    diffError: hostReason(diff.error),
                    files: diff.files,
                  }),
                  nowMs,
                  language: i18n.getSnapshot(),
                  ...threadRules(now),
                  ...files,
                }),
                ...(shownTab === "files"
                  ? strayDrafts({
                      drafts: draftComments(now),
                      files: diff.files,
                      hidesWhitespace: hidesWhitespace(),
                      canEdit: canEditComments(now),
                      language: i18n.getSnapshot(),
                    })
                  : []),
              ]
            : [],
        picker: picked,
      },
    };
  }

  function readFile(path: string, { documentOf, commentsOf, showsAnchor }: FileMemo): FileValue {
    const now = snapshot();
    const { detail, capabilities, copy } = now;
    const diff = shownDiff(now);
    const file = diff.files?.find((entry) => entry.path === path);
    // The link is about the file it opened with, not about the ones the reader turned to.
    const linkedHere = path === params.file;
    const anchor = linkedHere ? reviewAnchor(position.read()) : null;
    const pinned = linkedHere && position.read().reviewHead !== undefined;
    const supported = now.host === null || capabilities.diff || copy !== null;
    const block = reviewFilePositionBlock({
      block: now.block,
      pinned,
      supported,
      current: diff.current || opensCopy(copy),
      status: diff.status,
      hasFile: file !== undefined,
      missingAnchor: anchor !== null && (file === undefined || !showsAnchor({ file, ...anchor })),
    });
    const url = detail.data?.url.trim().replace(/\/+$/u, "");
    return fileValue({
      documentOf,
      title: number === null ? pullRequestText()("detail.title") : `#${number}`,
      path,
      diff,
      hidesWhitespace: hidesWhitespace(),
      revision: JSON.stringify([detail.data?.headSha, detail.data?.baseSha, commitOf(), path]),
      blocked: blockedState(now, block),
      supported,
      loadError: detail.data === null ? hostReason(detail.error?.message ?? null) : null,
      commit: commitOf(),
      hostName: resolveChangeRequestPresentationForKind(detail.data?.provider ?? "github")
        .providerName,
      filesUrl: url ? `${url}/files` : null,
      anchor,
      rules: fileRules(now, diff),
      canCopyWebLink: diff.current && webLinkOf(now) !== null,
      commentsOf: (ranges) =>
        commitOf()
          ? []
          : commentsOf({
              path,
              ranges,
              drafts: draftComments(now),
              headSha: detail.data?.headSha ?? null,
              canEdit: canEditComments(now),
              nowMs,
              language: i18n.getSnapshot(),
              ...threadRules(now),
            }),
      canComment: canComment(now, diff),
      reviewLabel:
        now.control.review !== null && draftComments(now).length > 0
          ? reviewButtonLabel(now.control.pending === "review", draftOf(now).comments)
          : null,
    });
  }

  // ── What the reader does ────────────────────────────────────────────

  const nextId = () => (opened += 1);
  /** Closes the form that sent, not one opened since. */
  const closing = (id: number) => () => {
    if (sheet.read()?.id === id) sheet.write(null);
  };
  /** The form again with a new id: its fields start from what is stored now. */
  const restartSheet = () => {
    const form = sheet.read();
    if (form !== null) sheet.write({ ...form, id: nextId() });
  };
  const askFirst = (question: Omit<Asked, "id">) => asked.write({ id: nextId(), ...question });

  function askToUpdateBranch({ control }: Snapshot) {
    if (control.updateBranch === null) return;
    if (control.blockedReason !== null || control.pending !== null) return;
    askFirst({
      ...updateBranchConfirmation(control.updateBranch.method),
      destructive: false,
      run: control.runUpdateBranch,
    });
  }

  /** A review goes to other people and cannot be taken back, so it is asked for first. */
  function askToReview(
    now: Snapshot,
    chosen: ChangeRequestReviewEvent | null,
    done: () => void = () => undefined,
  ) {
    const { control } = now;
    const { draftKey, draftTarget } = control;
    const draft = draftOf(now);
    if (number === null || draftKey === null || draftTarget === null) return;
    if (draft.access !== "ready") return;
    if (control.blockedReason !== null || control.pending !== null) return;
    const event = chosen ?? draft.event;
    // What was confirmed is what goes out: a load or an edit during the question is not sent.
    const stored = selectScopedReviewDraft(drafts.getState(), draftKey, draftTarget);
    const run = () => control.submitReview(stored, done, event);
    const hasSummary = draft.summary.trim() !== "";
    const isEmpty = draft.comments === 0 && !now.activity.data?.pendingReview?.commentsCount;
    if (!hasSummary && (event === "request_changes" || (event === "comment" && isEmpty))) {
      // It is refused here and says what is missing.
      run();
      return;
    }
    askFirst({
      ...reviewConfirmation({
        number,
        event,
        comments: draft.comments,
        outdatedNote: draft.outdatedNote,
        summary: draft.summary,
      }),
      destructive: false,
      run,
    });
  }

  function askToDelete(now: Snapshot, commentId: string | null) {
    const review = formDraft(now, commentId);
    if (review === null || commentId === null) return;
    const t = pullRequestText();
    askFirst({
      title: t("line.deleteAsk"),
      message: null,
      confirm: t("line.delete"),
      destructive: true,
      run: () => {
        drafts.getState().removeComment(review.draftKey, commentId, review.draftTarget);
        sheet.write(null);
      },
    });
  }

  /** Keeps the comment on this phone, for the lines and the head it was written on. */
  function saveLineComment(form: OpenSheet, body: string) {
    const review = formDraft(snapshot(), form.target?.commentId ?? null);
    const { target } = form;
    if (review === null || target === null || body === "") return;
    const store = drafts.getState();
    if (target.commentId !== null) {
      store.updateComment(review.draftKey, target.commentId, { body }, review.draftTarget);
    } else {
      const { from, to } = target;
      const isRange = from.side !== to.side || from.line !== to.line;
      store.addComment(
        review.draftKey,
        {
          path: target.path,
          line: to.line,
          side: to.side,
          ...(isRange ? { startLine: from.line, startSide: from.side } : {}),
          headSha: target.headSha,
          body,
        },
        review.draftTarget,
      );
    }
    sheet.write(null);
  }

  function submitForm(
    form: OpenSheet,
    {
      control,
      done,
      text,
      title,
      body,
    }: {
      readonly control: PullRequestActionsControl;
      readonly done: () => void;
      readonly text: string;
      readonly title: string | null;
      readonly body: string | null;
    },
  ) {
    switch (form.kind) {
      case "review":
        if (body !== null) draftOf({ control }).setSummary(body);
        askToReview(snapshot(), null, done);
        return;
      case "line-comment":
        saveLineComment(form, text);
        return;
      case "merge":
        control.runMerge(done);
        return;
      case "edit": {
        const next = { title: title ?? form.title, body: body ?? form.body };
        const edit = pullRequestDetailsEdit(form.start, next);
        if (edit !== null && next.title.trim())
          control.runUpdate(edit, pullRequestText()("saved"), done);
        return;
      }
      case "comment":
        if (text) control.addComment(text, done);
        return;
      case "reply":
        if (text && form.threadId !== null) control.replyToThread(form.threadId, text, done);
        return;
      case "reviewers":
      case "labels": {
        const edit = pullRequestListEdit(form.initial, form.chosen);
        if (edit === null) return;
        control.runUpdate(
          { kind: form.kind, ...edit },
          pullRequestText()(`${form.kind}.updated`),
          done,
        );
      }
    }
  }

  const complete = createCompletions({
    people: async () => {
      if (!wantsPeople) {
        wantsPeople = true;
        sync();
      }
      return people.read().data ?? (await people.read().refetch()).data ?? [];
    },
    host: () => {
      const cwd = cwdOf();
      const client = supervisor.read(environmentId)?.client;
      return cwd && client ? { cwd, sourceControl: client.sourceControl } : null;
    },
  });

  const stop = subscribeAll(
    [
      workspace.subscribe,
      position.subscribe,
      tab.subscribe,
      memory.subscribe,
      sheet.subscribe,
      asked.subscribe,
      chosenThreads.subscribe,
      i18n.subscribe,
      core.preferences.subscribePreferences,
      (listener) => drafts.subscribe(listener),
      (listener) => mobileHostedConnectionsStore.subscribe(listener),
    ],
    () => sync(),
  );
  const stopLifecycle = appLifecycle.subscribe(followScreen);
  sync();
  followScreen();

  return {
    read,
    readFile,
    keepPatch: async (keep) => {
      const now = snapshot();
      const diff = shownDiff(now);
      const actions = offlineActions(now, diff);
      if (keep ? actions.canSave === null : actions.entry === null) return;
      if (saved.isChanging()) return;
      memory.write({ ...memory.read(), error: null });
      const error = await saved.change(actions, {
        title: now.detail.data?.title ?? "",
        patch: diff.patch ?? "",
        stillCurrent: () => now.readsStillCurrent() && diff.stillCurrent(),
      });
      if (error !== null) memory.write({ ...memory.read(), error });
    },
    patchOf: (path) =>
      shownDiff(snapshot()).files?.find((file) => file.path === path)?.patch ?? null,
    setViewed: async (path, viewed) => {
      // Also while the answers on screen are being read again: the host refuses another head.
      if (!fileRules(snapshot(), changes.read()).canMark) return;
      memory.write({ ...memory.read(), error: null });
      const error = await marks.setViewed(path, viewed);
      if (error !== null) memory.write({ ...memory.read(), error });
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refresh,
    setOnScreen: (next) => {
      if (next === onScreen) return;
      onScreen = next;
      followScreen();
      if (!next) return;
      for (const reader of [details, activities, provider, people, labels, changes]) {
        reader.onFocus();
      }
    },
    selectTab: (next) => {
      if (next === tab.read()) return;
      const { commit: _commit, ...rest } = position.read();
      position.write({ ...rest, tab: next });
      tab.write(next);
    },
    answerNotice: async () => {
      const now = snapshot();
      if (now.block !== null || readNoticeOf(now)?.action === "retry") return refresh();
      if (readNoticeOf(now)?.action === "use-latest") now.control.acceptRevision();
    },
    openCurrent: () => position.write({ tab: tab.read() }),
    webLink: (file) => webLinkOf(snapshot(), file),
    openSheet: (kind, threadId) => {
      // One is still on its way: it comes back as it was sent, and closes or says why it failed.
      if (sentForm !== null) {
        sheet.write(sentForm);
        return;
      }
      const now = snapshot();
      const { control, detail } = now;
      if (detail.data === null || !now.offering) return;
      if (kind === "merge" && control.merge === null) {
        askToUpdateBranch(now);
        return;
      }
      const offered =
        kind === "review" || kind === "merge"
          ? shownPullRequestActionSheet(kind, control) !== null &&
            control.pending === null &&
            control.blockedReason === null
          : kind === "reply"
            ? mayWith(now, threadId).reply
            : // Opened with its lines, by `commentOnLines`.
              kind !== "line-comment" && control.edits[kind];
      if (!offered) return;
      // What went wrong before has nothing to do with this form.
      if (control.pending === null) memory.write({ ...memory.read(), error: null });
      sheet.write(openSheetFor(nextId(), kind, threadId, detail.data));
    },
    commentOnLines: (path, picked, to) => {
      const now = snapshot();
      const diff = changes.read();
      const headSha = now.detail.data?.headSha;
      const file = diff.files?.find((entry) => entry.path === path);
      if (!file || !headSha || !now.detail.data || !canComment(now, diff)) return;
      if (diffExcerpt(file.patch, picked, to, hidesWhitespace()) === null) return;
      const from = onSideOf(file.patch, picked, to, hidesWhitespace());
      const quote = diffExcerpt(file.patch, from, to, hidesWhitespace());
      sheet.write({
        ...openSheetFor(nextId(), "line-comment", null, now.detail.data),
        target: {
          commentId: null,
          path,
          label: linesLabel(from, to),
          from,
          to,
          headSha,
          quote,
        },
      });
    },
    editComment: (commentId) => {
      const now = snapshot();
      const comment = writableDraft(now)?.draft.comments.find((entry) => entry.id === commentId);
      if (comment === undefined || !now.detail.data || !canEditComments(now)) return;
      const file = changes.read().files?.find((entry) => entry.path === comment.path);
      const text = { title: "", body: comment.body };
      sheet.write({
        ...openSheetFor(nextId(), "line-comment", null, now.detail.data),
        ...text,
        start: text,
        target: targetOfDraft(comment, file, now.detail.data.headSha ?? null),
      });
    },
    closeSheet: () => sheet.write(null),
    editSheet: (title, body) => {
      const form = sheet.read();
      if (form === null) return;
      if (form.kind === "review") {
        if (body !== null) writtenDraftOf(snapshot()).setSummary(body);
        return;
      }
      sheet.write({ ...form, title: title ?? form.title, body: body ?? form.body });
    },
    selectSheetOption: (id) => {
      const form = sheet.read();
      const now = snapshot();
      const { control } = now;
      if (form?.kind === "merge") {
        const option = control.merge?.methods?.find((entry) => entry.method === id);
        if (option && option.disabledReason === null && control.pending === null) {
          control.setMethod(option.method);
        }
        return;
      }
      if (form?.kind !== "review" || control.blockedReason !== null || control.pending !== null) {
        return;
      }
      const option = control.review?.options.find((entry) => entry.event === id);
      if (option && !option.disabled) {
        draftOf(now).setEvent(option.event satisfies ChangeRequestReviewEvent);
      }
    },
    setDeleteBranch: (on) => {
      const { control } = snapshot();
      if (control.deleteBranch !== null && control.pending === null) control.setDeleteBranch(on);
    },
    searchPicker: (query) => {
      const form = sheet.read();
      if (form !== null) sheet.write({ ...form, query });
    },
    togglePicked: (id) => {
      const form = sheet.read();
      if (form === null) return;
      const chosen = form.chosen.includes(id)
        ? form.chosen.filter((entry) => entry !== id)
        : [...form.chosen, id];
      sheet.write({ ...form, chosen });
    },
    adoptDraft: () => {
      const now = snapshot();
      if (now.control.pending !== null) return;
      draftOf(now).adopt();
      restartSheet();
    },
    submitSheet: (title, body) => {
      const form = sheet.read();
      if (form === null) return;
      const { control } = snapshot();
      const done = closing(form.id);
      const text = (body ?? form.body).trim();
      const written = { ...form, title: title ?? form.title, body: body ?? form.body };
      submitForm(form, { control, done, text, title, body });
      const isWritten = form.kind === "comment" || form.kind === "reply" || form.kind === "edit";
      if (isWritten && memory.read().pending !== null) sentForm = written;
    },
    ask: (about) => {
      const now = snapshot();
      switch (about) {
        case "approve":
          askToReview(now, "approve");
          return;
        case "update-branch":
          askToUpdateBranch(now);
          return;
        case "discard-draft": {
          const target = sheet.read()?.target ?? null;
          if (target !== null) {
            askToDelete(now, target.commentId);
            return;
          }
          const { discardLocal } = draftOf(now);
          if (discardLocal === null) return;
          askFirst({
            title: draftText()("transfer.discardLocal"),
            message: null,
            confirm: pullRequestText()("review.discard"),
            destructive: true,
            run: () => {
              discardLocal();
              restartSheet();
            },
          });
        }
      }
    },
    confirm: (id) => {
      const question = asked.read();
      if (question?.id !== id) return;
      asked.write(null);
      const { control } = snapshot();
      // Only this phone changes, whatever is on its way or out of reach.
      if (sheet.read()?.target) {
        question.run();
        return;
      }
      if (control.pending !== null) return;
      if (control.blockedReason !== null) {
        memory.write({ ...memory.read(), error: control.blockedReason });
        return;
      }
      question.run();
    },
    cancelQuestion: () => asked.write(null),
    selectMergeOption: (id) => {
      const now = snapshot();
      if (id === "update-branch") {
        askToUpdateBranch(now);
        return;
      }
      const { control } = now;
      const method = control.merge?.methods?.find(
        (entry) => `method:${entry.method}` === id && entry.disabledReason === null,
      )?.method satisfies SourceControlChangeRequestMergeMethod | undefined;
      if (method && control.pending === null && control.blockedReason === null) {
        control.setMethod(method);
      }
    },
    resolveThread: (threadId, resolved) => {
      const now = snapshot();
      if (now.control.pending !== null || now.rechecking) return;
      sentThread = threadId;
      now.control.setThreadResolved(threadId, resolved);
      if (memory.read().pending !== "thread-resolve") return;
      chosenThreads.write(new Map(chosenThreads.read()).set(threadId, resolved));
    },
    rerunFailedChecks: () => {
      const { control, checks } = snapshot();
      control.rerunFailedChecks(rerunnablePullRequestRuns(checks));
    },
    complete,
    close: () => {
      closed = true;
      stop();
      stopLifecycle();
      stopClock?.();
      live?.stop();
      live = null;
      linked = null;
      for (const reader of [details, activities, provider, people, labels, changes, marks, saved]) {
        reader.stop();
      }
      actionState.close();
    },
  };
}
