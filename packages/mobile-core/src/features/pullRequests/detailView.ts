import { i18n } from "@ryco/client-runtime/i18n";
import { pullRequestsChangesMessages } from "@ryco/client-runtime/i18n/messages/pullRequestsChanges";
import {
  buildWebReviewLink,
  derivePullRequestsCapabilities,
  derivePullRequestSelectionChecks,
  derivePullRequestSelectionNextAction,
  selectScopedReviewDraft,
} from "@ryco/client-runtime/state/pull-request-review";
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
import { createMobileQueryReader } from "../../persistence/mobileQueryReader.ts";
import type { PhoneCore } from "../../runtime.ts";
import type { Workspace, workspaceSource } from "../chats/sources.ts";
import { createCompletions } from "./completions.ts";
import type { pullRequestsContract } from "./contract.ts";
import {
  detailActionBar,
  detailChecks,
  detailHeader,
  detailPeople,
  detailRerun,
  detailRowOf,
  detailStack,
  linkedChats,
  type DetailValue,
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
import {
  canRerunPullRequestChecks,
  pullRequestThreadActions,
  rerunnablePullRequestRuns,
  shownPullRequestActionSheet,
} from "./model/pullRequestActionsModel.ts";
import { pullRequestLiveChecksIntervalMs } from "./model/pullRequestCheckRingModel.ts";
import {
  approvePullRequestConfirmation,
  freshnessNoticeText,
  pullRequestReadNotice,
  READ_NOTICE_ACTION,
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
  pullRequestFreshness,
  reviewedRevision,
  seenRevision,
} from "./model/pullRequestFreshness.ts";
import { pullRequestDetailsEdit, pullRequestListEdit } from "./model/pullRequestPeopleModel.ts";
import {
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
import { followSourceControlProvider } from "./sourceControlProvider.ts";
import { hostReason, pullRequestText } from "./presentation.ts";
import { createSync, type ScreenView } from "./view.ts";

type DetailParams = (typeof pullRequestsContract)["topics"]["detail"]["params"]["Type"];
type State = DetailValue["state"];
type Question = (typeof pullRequestsContract)["commands"]["ask"]["payload"]["Type"]["about"];

/** The ages on the rows move on their own. */
const CLOCK_MS = 60_000;

const NO_PICKER_ROWS: DetailValue["lists"]["picker"] = [];

const draftText = () => i18n.translator(i18n.getSnapshot(), pullRequestsChangesMessages);

const UNTOUCHED: PullRequestActionsState = {
  method: null,
  deleteBranch: null,
  pending: null,
  error: null,
  notice: null,
  seen: null,
};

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
  readonly selectTab: (tab: PullRequestDetailTab) => void;
  readonly answerNotice: () => Promise<void>;
  readonly openCurrent: () => void;
  readonly webLink: () => string | null;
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

/** One pull request's screen: its reads, what may be done with it, and the form over it. */
export function openPullRequestDetail(
  core: Pick<PhoneCore, "platform" | "pullRequests">,
  workspace: ReturnType<typeof workspaceSource>,
  params: DetailParams,
): PullRequestDetailView {
  const { reads, sourceControl, drafts, supervisor, apis } = core.pullRequests;
  const { appLifecycle } = core.platform;
  const environmentId = EnvironmentId.make(params.environmentId);
  const projectId = ProjectId.make(params.projectId);
  const number = parsePullRequestNumberParam(params.number);
  const listeners = new Set<() => void>();
  const position = createCell(positionOf(params));
  const tab = createCell(reviewTab(params.tab ?? undefined));
  const memory = createCell(UNTOUCHED);
  const sheet = createCell<OpenSheet | null>(null);
  const asked = createCell<Asked | null>(null);
  /** Threads the reader just resolved or reopened, until the host's own answer says the same. */
  const chosenThreads = createCell<ReadonlyMap<string, boolean>>(new Map());
  /** The one of them that is on its way. */
  let sentThread: string | null = null;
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

  const sync = createSync(follow, () => {
    for (const listener of [...listeners]) listener();
  });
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
  const commitOf = () => (tab.read() === "files" ? position.read().commit : undefined);

  /** Everything the screen and its changes are decided from, as it is now. */
  function snapshot() {
    const project = projectOf();
    const cwd = project?.cwd ?? null;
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
    const block = blockOf(detail, capabilities.commitDiffs, cwd);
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
    };
  }
  type Snapshot = ReturnType<typeof snapshot>;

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
      fileRoute: false,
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
      fileRoute: false,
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

  function follow() {
    const cwd = projectOf()?.cwd ?? null;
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
    followLink(now);
    followDraftOwner(now);
    followChosenThreads(now);
    followSentForm();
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
    const cwd = projectOf()?.cwd ?? null;
    reads.requestFreshPullRequestDetail({ environmentId, cwd, number });
    await Promise.all([
      details.read().refetch(),
      derivePullRequestsCapabilities(provider.read()).activity ? activities.read().refetch() : null,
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
    }) =>
      derivePullRequestDetailItems({
        ...input,
        header: derivePullRequestHeader(input.detail, null),
        // The changes themselves are not read here: the files are the detail's own list.
        diff: { status: "waiting", error: null, files: null },
      }),
  );
  const rowsOf = derived(
    ({
      items,
      ...rules
    }: Pick<ThreadRules, keyof ThreadRules> & {
      readonly items: ReadonlyArray<PullRequestDetailItem>;
      readonly nowMs: number;
      readonly language: ReturnType<typeof i18n.getSnapshot>;
    }) => items.map((item) => detailRowOf(item, rules)),
  );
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
  const mayWith = (now: Snapshot, threadId: string | null) => {
    const rules = threadRules(now);
    const thread = rules.threads.find((entry) => entry.id === threadId);
    return thread === undefined || rules.blocked
      ? { reply: false, resolve: false }
      : pullRequestThreadActions({ thread, ...rules });
  };

  function webLinkOf({ detail }: Pick<Snapshot, "detail">): string | null {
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
        headSha: detail.data.headSha,
        baseSha: detail.data.baseSha,
        baseRefName: detail.data.baseRefName,
      },
      appUrl,
    );
  }

  function blockedState(now: Snapshot): State["blocked"] {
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
    if (now.block === null) return null;
    const { title, reason } = reviewPositionNotice(now.block);
    const checking = now.block === "checking";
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
    const offline =
      environment !== undefined &&
      environment.connectionState !== "connected" &&
      environment.connectionState !== "read-only";
    return now.detail.data === null || now.rechecking
      ? null
      : pullRequestReadNotice({
          freshness: now.freshness,
          offlineLabel: offline ? environment.label : null,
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
    if (control.notice !== null) return { text: control.notice, tone: "success" };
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
        filesNote:
          shownTab !== "files" || data === null
            ? null
            : commit
              ? t("detail.commitNote", { commit: commit.slice(0, 8), host: hostName })
              : t("detail.filesNote", { host: hostName }),
        rerun: detailRerun(
          control,
          canRerunPullRequestChecks({ detail: data, capabilities, role: now.environment?.role }),
          checks,
        ),
        loading: detail.isLoading || (shownTab === "conversation" && activity.isLoading),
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
          blocked === null
            ? rowsOf({
                items: itemsOf({
                  tab: shownTab,
                  commitSha: commit,
                  hostName,
                  detail: data,
                  activity: activity.data,
                  activitySupported: capabilities.activity,
                  hostKnown: now.host !== null,
                  checks,
                }),
                nowMs,
                language: i18n.getSnapshot(),
                ...threadRules(now),
              })
            : [],
        picker: picked,
      },
    };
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

  function askToApprove(now: Snapshot) {
    const { control } = now;
    const { draftKey, draftTarget } = control;
    const draft = draftOf(now);
    if (number === null || draftKey === null || draftTarget === null) return;
    if (draft.access !== "ready") return;
    if (control.blockedReason !== null || control.pending !== null) return;
    // What was confirmed is what goes out: a load or an edit during the question is not sent.
    const stored = selectScopedReviewDraft(drafts.getState(), draftKey, draftTarget);
    askFirst({
      ...approvePullRequestConfirmation({
        number,
        comments: draft.comments,
        outdatedNote: draft.outdatedNote,
        summary: draft.summary,
      }),
      destructive: false,
      run: () => control.submitReview(stored, () => undefined, "approve"),
    });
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
        draftOf({ control }).submit(done);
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
      const cwd = projectOf()?.cwd;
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
      for (const reader of [details, activities, provider, people, labels]) reader.onFocus();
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
    webLink: () => webLinkOf(snapshot()),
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
            : control.edits[kind];
      if (!offered) return;
      // What went wrong before has nothing to do with this form.
      if (control.pending === null) memory.write({ ...memory.read(), error: null });
      sheet.write(openSheetFor(nextId(), kind, threadId, detail.data));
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
          askToApprove(now);
          return;
        case "update-branch":
          askToUpdateBranch(now);
          return;
        case "discard-draft": {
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
      stop();
      stopLifecycle();
      stopClock?.();
      live?.stop();
      live = null;
      linked = null;
      for (const reader of [details, activities, provider, people, labels]) reader.stop();
    },
  };
}
