import { i18n } from "@ryco/client-runtime/i18n";
import { isTransportConnectionErrorMessage } from "@ryco/client-runtime/errors";
import { localeFormatters } from "@ryco/client-runtime/i18n/format";
import { mobileGitMessages } from "@ryco/client-runtime/i18n/messages/mobileGit";
import type {
  EnvironmentApi,
  EnvironmentId,
  GitStackedAction,
  VcsStatusResult,
} from "@ryco/contracts";
import { WorktreeId } from "@ryco/contracts/worktree";
import { requiresDefaultBranchConfirmation } from "@ryco/shared/gitDefaultBranch";

import {
  failureOf,
  implementFeature,
  type Feature,
  type TopicSource,
  type TopicValue,
} from "../../bridge/implement.ts";
import { every, subscribeAll } from "../../bridge/source.ts";
import { createMobileQueryReader } from "../../persistence/mobileQueryReader.ts";
import type { PhoneCore } from "../../runtime.ts";
import { errorMessage } from "../composer/errorMessage.ts";
import { checkouts, type CheckoutParams } from "./checkouts.ts";
import { sourceControlContract } from "./contract.ts";
import {
  branchNameProblem,
  branchToCreate,
  buildBranchSections,
  commitChoices,
  type BranchRow,
} from "./model/checkoutModel.ts";
import { sourceControlActionAvailability } from "./model/sourceControlModel.ts";

type StatusTopic = (typeof sourceControlContract)["topics"]["status"];
type BranchesTopic = (typeof sourceControlContract)["topics"]["branches"];
type Action = NonNullable<StatusTopic["state"]["Type"]["pull"]>;
type ActionId = Action["id"];
type Run = (typeof sourceControlContract)["commands"]["run"];

const BRANCH_SEARCH_DELAY_MS = 200;

const words = () => i18n.translator(i18n.getSnapshot(), mobileGitMessages);
type Words = ReturnType<typeof words>;

const STACKED: Readonly<Partial<Record<ActionId, GitStackedAction>>> = {
  push: "push",
  // Commits what is there first, as the Expo app's button does.
  "create-pull-request": "commit_push_pr",
  commit: "commit",
  "commit-push": "commit_push",
  "commit-pull-request": "commit_push_pr",
};

/* oxlint-disable ryco/no-untranslated-text -- keys of the catalog, not words */
const COMMIT_CHOICES = {
  commit: { id: "commit", title: "git.commitOnly", detail: "git.commitOnlyDetail" },
  commit_push: { id: "commit-push", title: "git.commitPush", detail: "git.commitPushDetail" },
  commit_push_pr: {
    id: "commit-pull-request",
    title: "git.commitPullRequest",
    detail: "git.commitPullRequestDetail",
  },
} as const;
/* oxlint-enable ryco/no-untranslated-text */

function progressOf(t: Words, action: ActionId): string {
  switch (action) {
    case "pull":
      return t("git.pulling");
    case "push":
      return t("git.pushing");
    case "initialize":
      return t("git.initializing");
    case "create-pull-request":
      return t("git.creatingPullRequest");
    case "commit":
    case "commit-push":
    case "commit-pull-request":
      return t("git.committing");
  }
}

/** That the machine is away, and how old what is shown is. */
export function savedNotice(t: Words, machine: string, checkedAt: number | null): string {
  if (checkedAt === null) return t("git.offline", { machine });
  const now = Date.now();
  const age = localeFormatters(i18n.getSnapshot().selection).relativeTime(
    Math.min(checkedAt, now),
    now,
    "long",
  );
  return t("git.offlineSince", { machine, age });
}

const phaseWords = (t: Words, phase: string): string | null =>
  phase === "commit"
    ? t("git.committing")
    : phase === "push"
      ? t("git.pushing")
      : phase === "pr"
        ? t("git.creatingPullRequest")
        : null;

function syncLabel(t: Words, status: VcsStatusResult): string {
  const parts = [
    status.aheadCount > 0 ? t("git.ahead", { count: status.aheadCount }) : null,
    status.behindCount > 0 ? t("git.behind", { count: status.behindCount }) : null,
  ].filter((part) => part !== null);
  if (parts.length > 0) return parts.join(" · ");
  return status.hasUpstream ? t("git.upToDate") : t("git.notPushed");
}

const UNKNOWN = {
  status: null,
  statusFailed: false,
  statusError: "",
  live: false,
  checkedAt: null,
} as const;

const wireFiles = (files: VcsStatusResult["workingTree"]["files"]) =>
  files.map((file) => {
    const cut = file.path.lastIndexOf("/") + 1;
    return {
      id: file.path,
      path: file.path,
      name: file.path.slice(cut),
      folder: file.path.slice(0, cut),
      // Git counts nothing in a new or a binary file; "+0 −0" would say that nothing changed.
      additions: file.insertions + file.deletions === 0 ? null : file.insertions,
      deletions: file.insertions + file.deletions === 0 ? null : file.deletions,
    };
  });

export function sourceControlFeature(core: PhoneCore): Feature {
  const shared = checkouts(core);
  const { busy, services } = shared;

  function statusTopic(params: CheckoutParams): TopicSource<StatusTopic> {
    return {
      read: (): TopicValue<StatusTopic> => {
        const t = words();
        const checkout = shared.resolve(params);
        const { cwd, connected, key, machineLabel: machine, project, worktree } = checkout;
        const { status, statusFailed, statusError, live, checkedAt } =
          cwd === null ? UNKNOWN : shared.read({ environmentId: checkout.environmentId, cwd });
        const problem = statusFailed ? statusError || t("git.statusFailed") : null;
        const running = key === null ? undefined : busy.get(key);
        // A status from before the connection was lost shows what was true: actions wait.
        const mutable = checkout.mutable && live && running === undefined;
        const can = sourceControlActionAvailability(status, mutable);
        const isRepository = status?.isRepo === true;
        const files = status?.workingTree.files.length ?? 0;
        const action = (id: ActionId, title: string, enabled: boolean, detail = ""): Action => ({
          id,
          title,
          detail,
          enabled,
          running: running?.action === id,
        });
        const branch = status?.refName ?? t("git.detached");
        const empty =
          cwd === null
            ? { title: t("review.workspaceTitle"), detail: t("review.workspaceDetail") }
            : status === null
              ? !connected
                ? {
                    title: t("review.workspaceTitle"),
                    detail: t("git.offlineEmpty", { machine }),
                  }
                : problem !== null
                  ? { title: t("git.statusFailed"), detail: statusError }
                  : null
              : isRepository
                ? null
                : { title: t("git.noRepositoryTitle"), detail: t("git.noRepositoryDetail") };
        return {
          state: {
            title: t("git.title"),
            loading:
              empty === null && (status === null || (connected && !live && problem === null)),
            ready: status !== null,
            empty,
            retryLabel: status === null && problem !== null ? t("review.tryAgain") : null,
            emptyAction:
              status !== null && !isRepository
                ? action("initialize", t("git.initialize"), mutable)
                : null,
            notice:
              empty !== null
                ? null
                : !connected
                  ? savedNotice(t, machine, checkedAt)
                  : !checkout.mutable
                    ? t("git.notReady", { machine })
                    : problem,
            projectLabel: worktree?.title?.trim() || project?.name || "",
            placeLabel: [machine, cwd].filter(Boolean).join(" · "),
            branch,
            branchAccessibilityLabel: t("git.branchLabel", { branch }),
            syncLabel: status === null ? "" : syncLabel(t, status),
            progress: running?.label ?? null,
            pull: isRepository ? action("pull", t("git.pull"), can.canPull) : null,
            push: isRepository ? action("push", t("git.push"), can.canPush) : null,
            commit: isRepository ? action("commit", t("git.commit"), can.canCommit) : null,
            createPullRequest:
              isRepository && status.pr === null && status.hasPrimaryRemote && !status.isDefaultRef
                ? action(
                    "create-pull-request",
                    t("git.createPullRequest"),
                    can.canCreatePullRequest,
                    t("git.createPullRequestDetail"),
                  )
                : null,
            pullRequestHeader: t("git.pullRequest"),
            pullRequest: status?.pr
              ? {
                  number: String(status.pr.number),
                  title: status.pr.title,
                  detail: `#${status.pr.number} · ${status.pr.headRef} → ${status.pr.baseRef}`,
                }
              : null,
            changesHeader: t("git.changes"),
            changesLabel: files === 0 ? t("git.clean") : t("git.uncommitted", { count: files }),
            viewChangesLabel: t("git.viewChanges"),
            hasChanges: files > 0,
            committedHeader: t("git.committed"),
            commitTitle: t("git.commitTitle"),
            messagePlaceholder: t("git.messagePlaceholder"),
            messageHint: t("git.messageHint"),
            commitChoicesHeader: t("git.afterCommitting"),
            commitChoices: commitChoices(status, mutable).map((choice) => {
              const { id, title, detail } = COMMIT_CHOICES[choice.action];
              return action(id, t(title), choice.enabled, t(detail));
            }),
          },
          lists: {
            changes: status ? wireFiles(status.workingTree.files) : [],
            committed: status?.committed ? wireFiles(status.committed.files) : [],
          },
        };
      },
      subscribe: (onChange) =>
        subscribeAll(
          [
            (changed) => shared.subscribe(params, { changes: false }, changed),
            i18n.subscribe,
            // The age of what was last known.
            every(60_000),
          ],
          onChange,
        ),
    };
  }

  function branchesTopic(
    params: CheckoutParams & { readonly query: string },
  ): TopicSource<BranchesTopic> {
    const query = params.query.trim();
    const { vcsRefsQuery: pages, vcsRefSearchQuery: searches } = shared.reads;
    /** What is known of the branches: the first page, or the ones the search found. */
    const refsOf = (environmentId: EnvironmentId, cwd: string) => {
      const page = pages.getSnapshot(pages.keyOf({ environmentId, cwd }));
      if (query === "") {
        return { ...page, refs: page.data?.refs ?? null, complete: page.data !== null };
      }
      const found = searches.getSnapshot(searches.keyOf({ environmentId, cwd, query }));
      if (found.data !== null) return { ...found, refs: found.data.refs, complete: true };
      // The ones at hand meanwhile, so that the list does not blink with every letter.
      const wanted = query.toLowerCase();
      const known = page.data?.refs.filter(({ name }) => name.toLowerCase().includes(wanted));
      const { savedAt } = page;
      return { ...found, savedAt, refs: known?.length ? known : null, complete: false };
    };

    const branch = (t: Words, row: BranchRow, mutable: boolean) => ({
      id: row.key,
      name: row.ref.name,
      detail: [
        row.ref.current ? t("git.current") : null,
        row.ref.isDefault ? t("git.default") : null,
        row.disabledReason === null ? null : t("git.elsewhere"),
      ]
        .filter((part) => part !== null)
        .join(" · "),
      current: row.current,
      enabled: mutable && !row.current && row.disabledReason === null,
    });

    return {
      read: (): TopicValue<BranchesTopic> => {
        const t = words();
        const { environmentId, cwd, connected, key, mutable, machineLabel } =
          shared.resolve(params);
        const running = key === null ? undefined : busy.get(key);
        const known = cwd === null ? null : refsOf(environmentId, cwd);
        const refs = known?.refs ?? null;
        const complete = known?.complete === true;
        const sections =
          refs === null || cwd === null
            ? { local: [], remote: [] }
            : buildBranchSections(refs, cwd);
        const createName = refs !== null && complete ? branchToCreate(query, refs) : null;
        const failure =
          cwd === null
            ? t("review.workspaceDetail")
            : !connected
              ? refs === null
                ? t("git.offlineEmpty", { machine: machineLabel })
                : null
              : known?.error
                ? errorMessage(known.error, t("git.branchesFailed"))
                : null;
        const notice =
          !connected && refs !== null ? savedNotice(t, machineLabel, known?.savedAt ?? null) : null;
        // A saved list is for reading.
        const isLive = known?.savedAt === null;
        const mayAct = mutable && isLive && running === undefined;
        const rows = sections.local.length + sections.remote.length;
        return {
          state: {
            title: t("git.branches"),
            searchPlaceholder: t("git.branchSearch"),
            loading: connected && failure === null && (!complete || !isLive),
            error: failure,
            notice,
            retryLabel: connected && known?.error ? t("review.tryAgain") : null,
            createName: mayAct ? createName : null,
            createLabel: createName === null ? "" : t("git.createBranch", { branch: createName }),
            problem:
              query !== "" && branchNameProblem(query) !== null
                ? t("git.invalidBranch", { branch: query })
                : null,
            empty:
              complete && rows === 0 && createName === null
                ? { title: t("git.noBranch"), detail: t("git.noBranchDetail") }
                : null,
            localHeader: t("git.localBranches"),
            remoteHeader: t("git.remoteBranches"),
            progress: running?.label ?? null,
          },
          lists: {
            local: sections.local.map((row) => branch(t, row, mayAct)),
            remote: sections.remote.map((row) => branch(t, row, mayAct)),
          },
        };
      },
      subscribe: (onChange) => {
        const deps = { supervisor: services.supervisor, isFocused: () => true, onChange };
        const page = createMobileQueryReader(pages, deps);
        const search = createMobileQueryReader(searches, deps);
        let isWaiting = query !== "";
        const show = () => {
          const { environmentId, cwd } = shared.resolve(params);
          if (cwd === null) return;
          page.show({ environmentId, cwd }, environmentId);
          if (query !== "" && !isWaiting) {
            search.show({ environmentId, cwd, query }, environmentId);
          }
        };
        const changed = () => {
          show();
          onChange();
        };
        const stop = subscribeAll(
          [(listener) => shared.subscribe(params, { changes: false }, listener), i18n.subscribe],
          changed,
        );
        // A word is typed letter by letter, each a topic of its own.
        const timer = setTimeout(() => {
          isWaiting = false;
          changed();
        }, BRANCH_SEARCH_DELAY_MS);
        show();
        return () => {
          clearTimeout(timer);
          stop();
          page.stop();
          search.stop();
        };
      },
    };
  }

  /** Runs one action in a checkout at a time, with the machine's own sentence when it fails. */
  async function act<Result>(
    params: CheckoutParams,
    action: { readonly id: string; readonly label: string },
    failure: (code: "not-ready" | "failed", message: string, cause?: unknown) => Error,
    work: (api: EnvironmentApi, cwd: string, say: (label: string) => void) => Promise<Result>,
  ): Promise<Result> {
    const t = words();
    const { environmentId, cwd, key, mutable, machineLabel } = shared.resolve(params);
    const api = services.readApi(environmentId);
    if (cwd === null || key === null) throw failure("not-ready", t("review.workspaceDetail"));
    if (api === undefined || !mutable) {
      throw failure("not-ready", t("git.notReady", { machine: machineLabel }));
    }
    if (busy.get(key) !== undefined) throw failure("not-ready", t("git.busy"));
    const say = (label: string) => busy.set(key, { action: action.id, label });
    say(action.label);
    // Its outcome is read even when the screen that asked for it has closed.
    const release = shared.hold(params);
    try {
      return await work(api, cwd, say);
    } catch (error) {
      // It may have happened all the same: nobody may take this for a no.
      const lost =
        services.readApi(environmentId) !== api ||
        isTransportConnectionErrorMessage(errorMessage(error, ""));
      const said = lost
        ? t("git.connectionLost", { machine: machineLabel })
        : errorMessage(error, t("git.failed"));
      throw failure("failed", said, error);
    } finally {
      // The status first, so that the screen never offers what was just done.
      try {
        await shared.refresh(params);
      } finally {
        busy.set(key, undefined);
        release();
      }
    }
  }

  const runFailure = failureOf(sourceControlContract.commands.run);

  /** Whether to ask depends on the branch the machine is on now, not on a saved answer. */
  async function knowBranch(params: CheckoutParams, failure: typeof runFailure): Promise<void> {
    const { environmentId, cwd, connected, machineLabel } = shared.resolve(params);
    if (cwd === null || !connected) return;
    if (shared.read({ environmentId, cwd }).live) return;
    const release = shared.hold(params);
    try {
      await shared.refresh(params);
      if (!shared.read({ environmentId, cwd }).live) {
        throw failure("not-ready", words()("git.notReady", { machine: machineLabel }));
      }
    } finally {
      release();
    }
  }

  /** What to ask before the default branch takes a push; null when nothing has to be asked. */
  function confirmationOf(
    params: CheckoutParams,
    action: ActionId,
  ): Run["result"]["Type"]["confirmation"] {
    const t = words();
    const stacked = STACKED[action];
    const { environmentId, cwd } = shared.resolve(params);
    const status = cwd === null ? null : shared.read({ environmentId, cwd }).status;
    if (stacked === undefined || status === null) return null;
    if (!requiresDefaultBranchConfirmation(stacked, status.isDefaultRef)) return null;
    const branch = status.refName ?? t("git.detached");
    const opensPullRequest = stacked === "commit_push_pr";
    const canMove = stacked !== "push";
    return {
      branch,
      title: opensPullRequest
        ? t("git.defaultPullRequestTitle", { branch })
        : t("git.defaultPushTitle", { branch }),
      detail: opensPullRequest
        ? t("git.defaultPullRequestDetail", { branch })
        : t(canMove ? "git.defaultPushDetail" : "git.defaultPushOnlyDetail", { branch }),
      continueLabel: opensPullRequest
        ? t("git.continuePullRequest")
        : t("git.continuePush", { branch }),
      featureLabel: canMove ? t("git.featureBranch") : null,
      cancelLabel: t("git.cancel"),
    };
  }

  return implementFeature(sourceControlContract, {
    topics: { status: statusTopic, branches: branchesTopic },
    commands: {
      refresh: async (params) => {
        await shared.refresh(params);
        return {};
      },
      run: async ({ action, message, choice, branch, ...params }) => {
        const t = words();
        await knowBranch(params, runFailure);
        if (choice !== null) {
          const { environmentId, cwd } = shared.resolve(params);
          const status = cwd === null ? null : shared.read({ environmentId, cwd }).status;
          const now = status?.refName ?? t("git.detached");
          // The answer was about another branch.
          if (status !== null && branch !== now) {
            throw runFailure("not-ready", t("git.branchMoved", { branch: now }));
          }
        } else {
          const confirmation = confirmationOf(params, action);
          if (confirmation !== null) return { confirmation, done: null };
        }
        const done = await act(
          params,
          { id: action, label: progressOf(t, action) },
          runFailure,
          async (api, cwd, say) => {
            if (action === "pull") {
              const { status } = await api.vcs.pull({ cwd });
              return {
                title: status === "pulled" ? t("git.pulled") : t("git.alreadyUpToDate"),
                detail: "",
              };
            }
            const stacked = STACKED[action];
            if (stacked === undefined) {
              await api.vcs.init({ cwd });
              return { title: t("git.initialized"), detail: "" };
            }
            const commitMessage = message.trim();
            const { toast } = await api.git.runStackedAction(
              {
                actionId: services.newId(),
                cwd,
                action: stacked,
                ...(commitMessage === "" ? {} : { commitMessage }),
                ...(choice === "feature" ? { featureBranch: true } : {}),
                ...(params.worktreeId === null
                  ? {}
                  : { worktreeId: WorktreeId.make(params.worktreeId) }),
              },
              {
                onProgress: (event) => {
                  const label = event.kind === "phase_started" && phaseWords(t, event.phase);
                  if (label) say(label);
                },
              },
            );
            return { title: toast.title, detail: toast.description ?? "" };
          },
        );
        return { confirmation: null, done };
      },
      switchBranch: async ({ branch, ...params }) => {
        const label = words()("git.switching", { branch });
        await act(
          params,
          { id: "switch", label },
          failureOf(sourceControlContract.commands.switchBranch),
          (api, cwd) => api.vcs.switchRef({ cwd, refName: branch }),
        );
        return {};
      },
      createBranch: async ({ branch, ...params }) => {
        const label = words()("git.creatingBranch", { branch });
        await act(
          params,
          { id: "create", label },
          failureOf(sourceControlContract.commands.createBranch),
          (api, cwd) => api.vcs.createRef({ cwd, refName: branch, switchRef: true }),
        );
        return {};
      },
    },
  });
}
