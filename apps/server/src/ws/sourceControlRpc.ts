import { publishRepositoryIssue } from "./issueChanges.ts";
import { Effect, Option } from "effect";
import {
  PullRequestWatchError,
  SourceControlProviderError,
  WS_METHODS,
  type ChangeRequest,
  type ChangeRequestCreateInput,
  type ChangeRequestState,
  type ChangeRequestUpdateAction,
  type OrchestrationCommand,
  type WorktreeId,
} from "@ryco/contracts";
import { observeRpcEffect } from "../observability/RpcInstrumentation.ts";
import {
  getChangeRequestHostCapabilities,
  type ChangeRequestHostRequest,
} from "@ryco/shared/changeRequestHostCapabilities";

import {
  linkPullRequestToWorkspace,
  pullRequestLinkFailure,
} from "../sourceControl/manualPullRequestLink.ts";
import {
  normalizeSourceBranch,
  parseSourceControlOwnerRef,
  requireChangeRequestCapability,
  unsupportedChangeRequestOperation,
  type OptionalChangeRequestOperation,
  type SourceControlProviderShape,
} from "../sourceControl/SourceControlProvider.ts";
import type { ChangeRequestRowRevalidation } from "../sourceControl/changeRequestRowRevalidation.ts";
import { withSourceControlBodyFile } from "../sourceControl/sourceControlBodyFile.ts";
import { PULL_REQUEST_INDEX_LIMIT } from "../sourceControl/pullRequestIndex.ts";
import { markServedWhilePaused, pausedUntilOf } from "../sourceControl/lastGoodWhilePaused.ts";
import { inBackgroundProcessLane } from "../processGovernor.ts";
import { defineWsHandlers, type WsRpcContext } from "./context.ts";

/** What a list without a limit returns (the hosts' own list default). */
const DEFAULT_CHANGE_REQUEST_LIST_LIMIT = 20;

/**
 * How long row reads (`view: "row"`) of one change request share a detail.
 * Short against the rows' 30 s poll: it folds rows, worktrees and clients that
 * ask together, and mutations and remote refreshes drop it at once.
 */
export const CHANGE_REQUEST_ROW_DETAIL_CACHE_TTL_MS = 10_000;

/** Actions that change the head branch, review gate, or open state, so linked worktrees must re-sync. */
function isLifecycleChangingAction(action: ChangeRequestUpdateAction): boolean {
  switch (action.kind) {
    case "close":
    case "reopen":
    case "set-draft":
    case "update-branch":
    case "auto-merge":
    case "delete-branch":
      return true;
    case "edit":
      return action.baseRefName !== undefined;
    case "reviewers":
    case "labels":
    case "assignees":
      return false;
  }
}

/** Pick the change request `gh pr create` (or its peers) just opened for this head. */
export function selectCreatedChangeRequest(
  candidates: ReadonlyArray<ChangeRequest>,
  input: Pick<ChangeRequestCreateInput, "baseRefName" | "headRefName">,
): ChangeRequest | null {
  const owner = parseSourceControlOwnerRef(input.headRefName)?.owner?.toLowerCase() ?? null;
  const refName = normalizeSourceBranch(input.headRefName);
  const matching = candidates.filter(
    (candidate) =>
      candidate.headRefName === refName &&
      candidate.state === "open" &&
      (owner === null ||
        candidate.headRepositoryOwnerLogin?.toLowerCase() === owner ||
        candidate.headRepositoryNameWithOwner?.toLowerCase().startsWith(`${owner}/`) === true),
  );
  return (
    matching.find((candidate) => candidate.baseRefName === input.baseRefName) ??
    matching.toSorted((left, right) => right.number - left.number)[0] ??
    null
  );
}

/**
 * Each server's row revalidation, keyed by its git workflow service (built once per server), so
 * connections share it and a second server in the same process (tests) gets its own.
 */
const rowRevalidationByServer = new WeakMap<object, Promise<ChangeRequestRowRevalidation>>();

export const makeSourceControlHandlers = (ctx: WsRpcContext) => {
  const {
    ownerEffect,
    sourceControlRepositories,
    sourceControlRegistry,
    refreshGitStatus,
    refreshLinkedWorktreeSourceControlStates,
    refreshStateForLinkedReference,
    createWorktreeForProject,
    callSourceControlWorkflowMethod,
    projectionSnapshotQuery,
    projectionWorktrees,
    dispatchNormalizedCommand,
    serverCommandId,
    toGitManagerError,
    gitWorkflow,
    pullRequestWatch,
  } = ctx;

  const linkFailure = pullRequestLinkFailure;

  /**
   * Row reads on host fingerprints, loaded with the first row read (off the boot path). One per
   * server, not per connection: every window, phone and reconnect shares what the rows learned.
   */
  const loadRowRevalidation = Effect.promise(() => {
    let rowRevalidation = rowRevalidationByServer.get(gitWorkflow);
    if (rowRevalidation === undefined) {
      rowRevalidation = import("../sourceControl/changeRequestRowRevalidation.ts").then((module) =>
        module.makeChangeRequestRowRevalidation(),
      );
      rowRevalidationByServer.set(gitWorkflow, rowRevalidation);
    }
    return rowRevalidation;
  });

  /** A live workspace and the checkout its source-control calls run in. */
  const requireLinkableWorktree = (worktreeId: WorktreeId, operation: string) =>
    Effect.gen(function* () {
      const worktree = yield* projectionWorktrees.getById({ worktreeId }).pipe(
        Effect.mapError((cause) => linkFailure(operation, "Could not load the workspace.", cause)),
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.fail(linkFailure(operation, "The workspace no longer exists.")),
            onSome: Effect.succeed,
          }),
        ),
      );
      if (worktree.archivedAt !== null) {
        return yield* linkFailure(operation, "The workspace is archived.");
      }
      // A removed checkout keeps its path on record; the project root reaches
      // the same repository.
      if (worktree.worktreePath !== null && !worktree.checkoutRemovedAt) {
        return { worktree, cwd: worktree.worktreePath };
      }
      const project = yield* projectionSnapshotQuery
        .getProjectShellById(worktree.projectId)
        .pipe(
          Effect.mapError((cause) => linkFailure(operation, "Could not load the project.", cause)),
        );
      if (Option.isNone(project)) {
        return yield* linkFailure(operation, "The workspace's project no longer exists.");
      }
      return { worktree, cwd: project.value.workspaceRoot };
    });

  const dispatchPullRequestLinks = (
    command: Omit<
      Extract<OrchestrationCommand, { readonly type: "worktree.pull-requests.update" }>,
      "type" | "commandId" | "updatedAt"
    >,
    operation: string,
  ) =>
    dispatchNormalizedCommand({
      type: "worktree.pull-requests.update",
      commandId: serverCommandId("worktree-pr-links"),
      updatedAt: new Date().toISOString(),
      ...command,
    }).pipe(
      Effect.mapError((cause) =>
        linkFailure(operation, "Could not update the workspace's pull requests.", cause),
      ),
      Effect.asVoid,
    );

  /** Links a change request that was just opened from a workspace checkout to that workspace. */
  const linkCreatedChangeRequest = (cwd: string, created: ChangeRequest) =>
    Effect.gen(function* () {
      const checkout = yield* projectionWorktrees.findActiveByWorktreePath({ worktreePath: cwd });
      if (Option.isNone(checkout) || checkout.value.origin === "main") return;
      yield* dispatchPullRequestLinks(
        {
          worktreeId: checkout.value.worktreeId,
          upserts: [
            {
              number: created.number,
              title: created.title,
              url: created.url,
              state: created.state,
              isDraft: created.isDraft ?? null,
              headRefName: created.headRefName,
              baseRefName: created.baseRefName,
              source: "created",
            },
          ],
        },
        WS_METHODS.sourceControlCreateChangeRequest,
      );
    }).pipe(Effect.ignoreCause({ log: true }));

  /**
   * Resolve the provider for `cwd`, failing fast (before the provider loads)
   * when the host capability matrix says it cannot serve `request`.
   */
  const resolveCapableProvider = (
    cwd: string,
    request: ChangeRequestHostRequest,
    verified?: SourceControlProviderShape,
  ) =>
    (verified ? Effect.succeed(verified) : sourceControlRegistry.resolve({ cwd })).pipe(
      Effect.tap((provider) => requireChangeRequestCapability(provider.kind, request)),
    );

  /**
   * Run a list or search read for `cwd`. A checkout without a recognized
   * hosting provider (no remote yet, or an unrecognized host) resolves to the
   * `unknown` provider, which hosts nothing: its lists are empty, just as git
   * status reports no change request for it. Panels list on open, so this
   * answers `empty` instead of failing every read; reads of one item and every
   * mutation still fail clearly. Recognized hosts keep the capability check
   * (when `request` is given) and their own errors.
   */
  const listFromHostingProvider = <A, R = never>(input: {
    readonly cwd: string;
    readonly empty: NoInfer<A>;
    readonly onEmpty?: (empty: A) => Effect.Effect<void, never, R>;
    readonly request?: ChangeRequestHostRequest;
    readonly list: (
      provider: SourceControlProviderShape,
    ) => Effect.Effect<A, SourceControlProviderError, R>;
  }) =>
    sourceControlRegistry.resolve({ cwd: input.cwd }).pipe(
      Effect.flatMap((provider) => {
        if (provider.kind === "unknown") {
          return input.onEmpty
            ? Effect.as(input.onEmpty(input.empty), input.empty)
            : Effect.succeed(input.empty);
        }
        const capable =
          input.request === undefined
            ? Effect.void
            : requireChangeRequestCapability(provider.kind, input.request);
        return capable.pipe(Effect.andThen(() => input.list(provider)));
      }),
    );

  /** Resolve a capable provider for `cwd` and call an optional change request method, failing clearly when absent. */
  const callOptionalChangeRequestMethod = <I, A>(
    cwd: string,
    request: ChangeRequestHostRequest & { readonly operation: OptionalChangeRequestOperation },
    select: (
      provider: SourceControlProviderShape,
    ) => ((input: I) => Effect.Effect<A, SourceControlProviderError>) | undefined,
    input: I,
    verified?: SourceControlProviderShape,
  ) =>
    resolveCapableProvider(cwd, request, verified).pipe(
      Effect.flatMap((provider) => {
        const method = select(provider);
        return method
          ? method(input)
          : unsupportedChangeRequestOperation(provider.kind, request.operation);
      }),
    );

  /** After a change request mutation: cached list rows of its repository are stale now. */
  const refreshLinkedChangeRequest = (cwd: string, reference: string) =>
    Effect.all(
      [
        gitWorkflow.invalidateRepositoryLists(cwd),
        refreshStateForLinkedReference({ cwd, kind: "pr", reference }),
      ],
      { discard: true },
    );

  // The workspace's link (discovered now if git status alone knew the pull
  // request) lands before git status reports the new state, so the surfaces
  // never drop the pull request in between.
  const refreshChangeRequestLifecycle = (cwd: string, reference: string, reason: string) => {
    const parsed = Number.parseInt(reference.replace(/^#/u, ""), 10);
    const pullRequestNumber = Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
    return Effect.all(
      [
        refreshLinkedChangeRequest(cwd, reference),
        refreshLinkedWorktreeSourceControlStates({
          cwd,
          reason,
          force: true,
          lifecycle: { pullRequestNumber },
        }),
      ],
      { concurrency: 2, discard: true },
    ).pipe(Effect.andThen(refreshGitStatus(cwd)));
  };

  /**
   * Picker rows: open and recent lists come from the repository's change request index (lean
   * rows shared with status and discovery reads, usually warm); other states ask the host for
   * the same lean fields. Falls back to the host when the index cannot answer, except while the
   * host is rate limiting: it would answer the same list read the same way.
   */
  const listPickerChangeRequests = (
    provider: SourceControlProviderShape,
    input: {
      readonly cwd: string;
      readonly state: ChangeRequestState | "all";
      readonly limit: number;
      readonly fresh?: boolean;
    },
  ) =>
    Effect.gen(function* () {
      if (input.state === "open" || input.state === "all") {
        const indexed = yield* gitWorkflow
          .indexedChangeRequests({
            cwd: input.cwd,
            scope: input.state,
            ...(input.fresh ? { fresh: true } : {}),
          })
          .pipe(
            Effect.catch((error) =>
              error.reason === "rate-limited" ? Effect.fail(error) : Effect.succeed(null),
            ),
          );
        if (
          indexed !== null &&
          (indexed.length >= input.limit || indexed.length < PULL_REQUEST_INDEX_LIMIT)
        ) {
          // Rows served while the forge is paused keep saying so.
          const pausedUntil = pausedUntilOf(indexed);
          const rows = indexed.slice(0, input.limit);
          return pausedUntil === null ? rows : markServedWhilePaused(rows, pausedUntil);
        }
      }
      return yield* provider.listChangeRequests({
        cwd: input.cwd,
        headSelector: "",
        state: input.state,
        limit: input.limit,
        includeStackSummary: false,
        fields: "summary",
      });
    });

  return defineWsHandlers({
    [WS_METHODS.sourceControlLookupRepository]: (input) =>
      observeRpcEffect(
        WS_METHODS.sourceControlLookupRepository,
        ownerEffect(
          WS_METHODS.sourceControlLookupRepository,
          sourceControlRepositories.lookupRepository(input),
        ),
        {
          "rpc.aggregate": "source-control",
        },
      ),
    [WS_METHODS.sourceControlSearchRepositories]: (input) =>
      observeRpcEffect(
        WS_METHODS.sourceControlSearchRepositories,
        ownerEffect(
          WS_METHODS.sourceControlSearchRepositories,
          sourceControlRepositories.searchRepositories(input),
        ),
        {
          "rpc.aggregate": "source-control",
        },
      ),
    [WS_METHODS.sourceControlCloneRepository]: (input) =>
      observeRpcEffect(
        WS_METHODS.sourceControlCloneRepository,
        ownerEffect(
          WS_METHODS.sourceControlCloneRepository,
          sourceControlRepositories.cloneRepository(input),
        ),
        {
          "rpc.aggregate": "source-control",
        },
      ),
    [WS_METHODS.sourceControlPublishRepository]: (input) =>
      observeRpcEffect(
        WS_METHODS.sourceControlPublishRepository,
        ownerEffect(
          WS_METHODS.sourceControlPublishRepository,
          sourceControlRepositories
            .publishRepository(input)
            .pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
        ),
        {
          "rpc.aggregate": "source-control",
        },
      ),
    [WS_METHODS.sourceControlGetGitHubProjectBoard]: (input) =>
      ownerEffect(
        WS_METHODS.sourceControlGetGitHubProjectBoard,
        Effect.promise(() => import("../sourceControl/gitHubProjectBoard.ts")).pipe(
          Effect.flatMap(({ readGitHubProjectBoard }) =>
            readGitHubProjectBoard(ctx.boardProcess, input),
          ),
        ),
      ),
    [WS_METHODS.sourceControlListIssues]: ({ cwd, state, limit }) =>
      observeRpcEffect(
        WS_METHODS.sourceControlListIssues,
        ownerEffect(
          WS_METHODS.sourceControlListIssues,
          listFromHostingProvider({
            cwd,
            empty: [],
            list: (provider) =>
              provider.listIssues({
                cwd,
                state,
                ...(limit !== undefined ? { limit } : {}),
              }),
          }).pipe(
            Effect.tap((items) =>
              refreshLinkedWorktreeSourceControlStates({
                cwd,
                reason: "sourceControl.listIssues",
                knownIssues: items,
              }),
            ),
          ),
        ),
        {
          "rpc.aggregate": "source-control",
        },
      ),
    [WS_METHODS.sourceControlGetIssue]: ({ cwd, reference, fullContent }) =>
      observeRpcEffect(
        WS_METHODS.sourceControlGetIssue,
        ownerEffect(
          WS_METHODS.sourceControlGetIssue,
          sourceControlRegistry.resolve({ cwd }).pipe(
            Effect.flatMap((provider) =>
              provider.getIssue({
                cwd,
                reference,
                ...(fullContent !== undefined ? { fullContent } : {}),
              }),
            ),
            Effect.tap(() => refreshStateForLinkedReference({ cwd, kind: "issue", reference })),
          ),
        ),
        {
          "rpc.aggregate": "source-control",
        },
      ),
    [WS_METHODS.sourceControlAddIssueComment]: ({ cwd, reference, body, clientMutationId }) =>
      observeRpcEffect(
        WS_METHODS.sourceControlAddIssueComment,
        ownerEffect(
          WS_METHODS.sourceControlAddIssueComment,
          sourceControlRegistry.resolve({ cwd }).pipe(
            Effect.flatMap((provider) =>
              provider.addIssueComment({
                cwd,
                reference,
                body,
                ...(clientMutationId !== undefined ? { clientMutationId } : {}),
              }),
            ),
            Effect.tap((detail) => publishRepositoryIssue(ctx, cwd, detail)),
            Effect.map((detail) => ({ detail })),
            Effect.tap(() => refreshStateForLinkedReference({ cwd, kind: "issue", reference })),
          ),
        ),
        {
          "rpc.aggregate": "source-control",
        },
      ),
    [WS_METHODS.sourceControlAddIssueCommentReaction]: ({ cwd, reference, commentId, content }) =>
      observeRpcEffect(
        WS_METHODS.sourceControlAddIssueCommentReaction,
        ownerEffect(
          WS_METHODS.sourceControlAddIssueCommentReaction,
          sourceControlRegistry.resolve({ cwd }).pipe(
            Effect.flatMap((provider) =>
              provider.addIssueCommentReaction({
                cwd,
                reference,
                commentId,
                content,
              }),
            ),
            Effect.tap((detail) => publishRepositoryIssue(ctx, cwd, detail)),
            Effect.map((detail) => ({ detail })),
            Effect.tap(() => refreshStateForLinkedReference({ cwd, kind: "issue", reference })),
          ),
        ),
        {
          "rpc.aggregate": "source-control",
        },
      ),
    [WS_METHODS.sourceControlSearchIssues]: ({ cwd, query, state, limit }) =>
      observeRpcEffect(
        WS_METHODS.sourceControlSearchIssues,
        ownerEffect(
          WS_METHODS.sourceControlSearchIssues,
          listFromHostingProvider({
            cwd,
            empty: [],
            list: (provider) =>
              provider.searchIssues({
                cwd,
                query,
                ...(state !== undefined ? { state } : {}),
                ...(limit !== undefined ? { limit } : {}),
              }),
          }).pipe(
            Effect.tap((items) =>
              refreshLinkedWorktreeSourceControlStates({
                cwd,
                reason: "sourceControl.searchIssues",
                knownIssues: items,
              }),
            ),
          ),
        ),
        {
          "rpc.aggregate": "source-control",
        },
      ),
    [WS_METHODS.sourceControlListChangeRequests]: ({
      cwd,
      state,
      limit,
      query,
      involvement,
      view,
      fresh,
    }) => {
      const trimmedQuery = query?.trim() ?? "";
      const picker = view === "picker";
      const refreshLinked = (items: ReadonlyArray<ChangeRequest>) =>
        pausedUntilOf(items) !== null
          ? Effect.void
          : refreshLinkedWorktreeSourceControlStates({
              cwd,
              reason: "sourceControl.listChangeRequests",
              knownPullRequests: items,
            });
      // Involvement is a server-side filtered list; a bare query is the host's search.
      const request: ChangeRequestHostRequest =
        involvement !== undefined
          ? { operation: "listChangeRequests", involvement, query: trimmedQuery }
          : trimmedQuery.length > 0
            ? { operation: "searchChangeRequests" }
            : { operation: "listChangeRequests" };
      return observeRpcEffect(
        WS_METHODS.sourceControlListChangeRequests,
        ownerEffect(
          WS_METHODS.sourceControlListChangeRequests,
          listFromHostingProvider({
            cwd,
            empty: [],
            request,
            onEmpty: refreshLinked,
            list: (provider) => {
              const load = Effect.suspend(() => {
                if (involvement !== undefined) {
                  // Involvement is a server-side search: state and query combine with it.
                  return provider.listChangeRequests({
                    cwd,
                    headSelector: "",
                    state,
                    involvement,
                    ...(trimmedQuery.length > 0 ? { query: trimmedQuery } : {}),
                    ...(limit !== undefined ? { limit } : {}),
                  });
                }
                if (trimmedQuery.length > 0) {
                  return provider.searchChangeRequests({
                    cwd,
                    query: trimmedQuery,
                    state,
                    ...(fresh ? { fresh: true } : {}),
                    ...(limit !== undefined ? { limit } : {}),
                  });
                }
                if (picker) {
                  return listPickerChangeRequests(provider, {
                    cwd,
                    state,
                    limit: limit ?? DEFAULT_CHANGE_REQUEST_LIST_LIMIT,
                    ...(fresh ? { fresh: true } : {}),
                  });
                }
                return provider.listChangeRequests({
                  cwd,
                  headSelector: "",
                  state,
                  ...(limit !== undefined ? { limit } : {}),
                });
              });
              return gitWorkflow.cachedRepositoryList({
                cwd,
                key: JSON.stringify([
                  "changeRequests",
                  state,
                  involvement ?? null,
                  trimmedQuery,
                  limit ?? null,
                  picker,
                ]),
                ...(fresh ? { fresh: true } : {}),
                load: load.pipe(Effect.tap(refreshLinked)),
                // A superseded response may still reach its caller. Only the current
                // live listing can update the linked worktrees.
                revalidate: (_, isCurrent) =>
                  load.pipe(
                    Effect.tap((items) => (isCurrent() ? refreshLinked(items) : Effect.void)),
                  ),
              });
            },
          }),
        ),
        {
          "rpc.aggregate": "source-control",
        },
      );
    },
    [WS_METHODS.sourceControlSearchChangeRequests]: ({ cwd, query, state, limit }) =>
      observeRpcEffect(
        WS_METHODS.sourceControlSearchChangeRequests,
        ownerEffect(
          WS_METHODS.sourceControlSearchChangeRequests,
          listFromHostingProvider({
            cwd,
            empty: [],
            request: { operation: "searchChangeRequests" },
            list: (provider) =>
              provider.searchChangeRequests({
                cwd,
                query,
                ...(state !== undefined ? { state } : {}),
                ...(limit !== undefined ? { limit } : {}),
              }),
          }).pipe(
            Effect.tap((items) =>
              refreshLinkedWorktreeSourceControlStates({
                cwd,
                reason: "sourceControl.searchChangeRequests",
                knownPullRequests: items,
              }),
            ),
          ),
        ),
        {
          "rpc.aggregate": "source-control",
        },
      ),
    [WS_METHODS.sourceControlGetChangeRequestDetail]: ({
      cwd,
      reference,
      fullContent,
      view,
      fresh,
    }) =>
      observeRpcEffect(
        WS_METHODS.sourceControlGetChangeRequestDetail,
        ownerEffect(
          WS_METHODS.sourceControlGetChangeRequestDetail,
          Effect.suspend(() => {
            const provider = sourceControlRegistry.resolve({ cwd });
            const detail = loadRowRevalidation.pipe(
              Effect.flatMap((reads) =>
                reads.readDetail({
                  cwd,
                  reference,
                  fullContent,
                  // Passive row glyphs: every visible row polls its change request, which is
                  // several forge children each. They queue in the background lane behind
                  // the focused surfaces, and keep their last good detail while the forge is
                  // rate limiting.
                  row: view === "row",
                  fresh: fresh === true,
                  rowTtlMs: CHANGE_REQUEST_ROW_DETAIL_CACHE_TTL_MS,
                  cachedRepositoryList: gitWorkflow.cachedRepositoryList,
                  load: provider.pipe(
                    Effect.flatMap((loaded) =>
                      loaded.getChangeRequestDetail({
                        cwd,
                        reference,
                        ...(fullContent !== undefined ? { fullContent } : {}),
                      }),
                    ),
                  ),
                  refreshLinked: (reported) =>
                    refreshStateForLinkedReference({
                      cwd,
                      kind: "pr",
                      reference,
                      ...(reported === undefined ? {} : { reported }),
                    }),
                  provider,
                }),
              ),
            );
            return view === "row" ? detail.pipe(inBackgroundProcessLane) : detail;
          }),
        ),
        {
          "rpc.aggregate": "source-control",
        },
      ),
    [WS_METHODS.sourceControlAddChangeRequestComment]: ({
      cwd,
      reference,
      body,
      clientMutationId,
    }) =>
      observeRpcEffect(
        WS_METHODS.sourceControlAddChangeRequestComment,
        ownerEffect(
          WS_METHODS.sourceControlAddChangeRequestComment,
          resolveCapableProvider(cwd, { operation: "addChangeRequestComment" }).pipe(
            Effect.flatMap((provider) =>
              provider.addChangeRequestComment({
                cwd,
                reference,
                body,
                ...(clientMutationId !== undefined ? { clientMutationId } : {}),
              }),
            ),
            Effect.map((detail) => ({ detail })),
            Effect.tap(() => refreshLinkedChangeRequest(cwd, reference)),
          ),
        ),
        {
          "rpc.aggregate": "source-control",
        },
      ),
    [WS_METHODS.sourceControlAddChangeRequestCommentReaction]: ({
      cwd,
      reference,
      commentId,
      content,
    }) =>
      observeRpcEffect(
        WS_METHODS.sourceControlAddChangeRequestCommentReaction,
        ownerEffect(
          WS_METHODS.sourceControlAddChangeRequestCommentReaction,
          resolveCapableProvider(cwd, { operation: "addChangeRequestCommentReaction" }).pipe(
            Effect.flatMap((provider) =>
              provider.addChangeRequestCommentReaction({
                cwd,
                reference,
                commentId,
                content,
              }),
            ),
            Effect.map((detail) => ({ detail })),
            Effect.tap(() => refreshLinkedChangeRequest(cwd, reference)),
          ),
        ),
        {
          "rpc.aggregate": "source-control",
        },
      ),
    [WS_METHODS.sourceControlGetChangeRequestFilesViewed]: (input) =>
      observeRpcEffect(
        WS_METHODS.sourceControlGetChangeRequestFilesViewed,
        ownerEffect(
          WS_METHODS.sourceControlGetChangeRequestFilesViewed,
          sourceControlRegistry.resolve({ cwd: input.cwd }).pipe(
            Effect.flatMap((provider) =>
              provider.getChangeRequestFilesViewed &&
              getChangeRequestHostCapabilities(provider.kind).viewedFiles
                ? provider.getChangeRequestFilesViewed(input)
                : Effect.succeed({
                    provider: provider.kind,
                    capability: { storage: "unsupported" as const },
                    headSha: null,
                    files: [],
                  }),
            ),
          ),
        ),
        { "rpc.aggregate": "source-control" },
      ),
    [WS_METHODS.sourceControlSetChangeRequestFileViewed]: (input) =>
      observeRpcEffect(
        WS_METHODS.sourceControlSetChangeRequestFileViewed,
        ownerEffect(
          WS_METHODS.sourceControlSetChangeRequestFileViewed,
          resolveCapableProvider(input.cwd, { operation: "setChangeRequestFileViewed" }).pipe(
            Effect.flatMap((provider) =>
              provider.setChangeRequestFileViewed
                ? provider.setChangeRequestFileViewed(input)
                : Effect.fail(
                    new SourceControlProviderError({
                      provider: provider.kind,
                      operation: "setChangeRequestFileViewed",
                      detail: "Viewed files are not supported by this provider.",
                    }),
                  ),
            ),
          ),
        ),
        { "rpc.aggregate": "source-control" },
      ),
    [WS_METHODS.sourceControlGetChangeRequestDiff]: (input) =>
      observeRpcEffect(
        WS_METHODS.sourceControlGetChangeRequestDiff,
        ownerEffect(
          WS_METHODS.sourceControlGetChangeRequestDiff,
          resolveCapableProvider(input.cwd, {
            operation: "getChangeRequestDiff",
            commitSha: input.commitSha,
          }).pipe(Effect.flatMap((provider) => provider.getChangeRequestDiff(input))),
        ),
        {
          "rpc.aggregate": "source-control",
        },
      ),
    [WS_METHODS.sourceControlMergeChangeRequest]: (input) =>
      observeRpcEffect(
        WS_METHODS.sourceControlMergeChangeRequest,
        ownerEffect(
          WS_METHODS.sourceControlMergeChangeRequest,
          callOptionalChangeRequestMethod(
            input.cwd,
            {
              operation: "mergeChangeRequest",
              mergeMethod: input.mergeMethod,
              deleteBranch: input.deleteBranch,
              expectedHeadSha: input.expectedHeadSha,
            },
            (provider) => provider.mergeChangeRequest,
            input,
          ).pipe(
            Effect.tap(() =>
              refreshChangeRequestLifecycle(
                input.cwd,
                input.reference,
                "sourceControl.mergeChangeRequest",
              ),
            ),
          ),
        ),
        {
          "rpc.aggregate": "source-control",
        },
      ),
    [WS_METHODS.sourceControlGetChangeRequestActivity]: (input) =>
      observeRpcEffect(
        WS_METHODS.sourceControlGetChangeRequestActivity,
        ownerEffect(
          WS_METHODS.sourceControlGetChangeRequestActivity,
          callOptionalChangeRequestMethod(
            input.cwd,
            { operation: "getChangeRequestActivity" },
            (provider) => provider.getChangeRequestActivity,
            input,
          ),
        ),
        { "rpc.aggregate": "source-control" },
      ),
    [WS_METHODS.sourceControlGetChangeRequestFileContents]: (input) =>
      observeRpcEffect(
        WS_METHODS.sourceControlGetChangeRequestFileContents,
        ownerEffect(
          WS_METHODS.sourceControlGetChangeRequestFileContents,
          callOptionalChangeRequestMethod(
            input.cwd,
            { operation: "getChangeRequestFileContents" },
            (provider) => provider.getChangeRequestFileContents,
            input,
          ),
        ),
        { "rpc.aggregate": "source-control" },
      ),
    [WS_METHODS.sourceControlTransferReviewDraft]: (input) =>
      ownerEffect(
        WS_METHODS.sourceControlTransferReviewDraft,
        Effect.promise(() => import("./reviewDraftTransfer.ts")).pipe(
          Effect.flatMap(({ transferReviewDraft }) => transferReviewDraft(ctx, input)),
        ),
      ),
    [WS_METHODS.sourceControlSubmitChangeRequestReview]: ({ transferTarget, ...input }) =>
      observeRpcEffect(
        WS_METHODS.sourceControlSubmitChangeRequestReview,
        ownerEffect(
          WS_METHODS.sourceControlSubmitChangeRequestReview,
          Effect.gen(function* () {
            // Reuse the provider whose account and checkout were just verified.
            let verified: SourceControlProviderShape | undefined;
            if (transferTarget) {
              const { checkTransferredReview } = yield* Effect.promise(
                () => import("./reviewDraftTransfer.ts"),
              );
              verified = yield* checkTransferredReview(ctx, transferTarget, input);
            }
            return yield* callOptionalChangeRequestMethod(
              input.cwd,
              {
                operation: "submitChangeRequestReview",
                event: input.event,
                commentCount: input.comments.length,
              },
              (provider) => provider.submitChangeRequestReview,
              // Forgejo supports rotating secret references. Carry the expected
              // account into the operation that resolves and pins its credential.
              verified?.kind === "forgejo" && transferTarget ? { ...input, transferTarget } : input,
              verified,
            );
          }).pipe(Effect.tap(() => refreshLinkedChangeRequest(input.cwd, input.reference))),
        ),
        { "rpc.aggregate": "source-control" },
      ),
    [WS_METHODS.sourceControlReplyToReviewThread]: (input) =>
      observeRpcEffect(
        WS_METHODS.sourceControlReplyToReviewThread,
        ownerEffect(
          WS_METHODS.sourceControlReplyToReviewThread,
          callOptionalChangeRequestMethod(
            input.cwd,
            { operation: "replyToReviewThread" },
            (provider) => provider.replyToReviewThread,
            input,
          ).pipe(Effect.tap(() => refreshLinkedChangeRequest(input.cwd, input.reference))),
        ),
        { "rpc.aggregate": "source-control" },
      ),
    [WS_METHODS.sourceControlSetReviewThreadResolved]: (input) =>
      observeRpcEffect(
        WS_METHODS.sourceControlSetReviewThreadResolved,
        ownerEffect(
          WS_METHODS.sourceControlSetReviewThreadResolved,
          callOptionalChangeRequestMethod(
            input.cwd,
            { operation: "setReviewThreadResolved" },
            (provider) => provider.setReviewThreadResolved,
            input,
          ).pipe(Effect.tap(() => refreshLinkedChangeRequest(input.cwd, input.reference))),
        ),
        { "rpc.aggregate": "source-control" },
      ),
    [WS_METHODS.sourceControlUpdateChangeRequestComment]: (input) =>
      observeRpcEffect(
        WS_METHODS.sourceControlUpdateChangeRequestComment,
        ownerEffect(
          WS_METHODS.sourceControlUpdateChangeRequestComment,
          callOptionalChangeRequestMethod(
            input.cwd,
            { operation: "updateChangeRequestComment", action: input.action },
            (provider) => provider.updateChangeRequestComment,
            input,
          ).pipe(Effect.tap(() => refreshLinkedChangeRequest(input.cwd, input.reference))),
        ),
        { "rpc.aggregate": "source-control" },
      ),
    [WS_METHODS.sourceControlUpdateChangeRequest]: (input) =>
      observeRpcEffect(
        WS_METHODS.sourceControlUpdateChangeRequest,
        ownerEffect(
          WS_METHODS.sourceControlUpdateChangeRequest,
          callOptionalChangeRequestMethod(
            input.cwd,
            {
              operation: "updateChangeRequest",
              action: input.action.kind,
              ...(input.action.kind === "update-branch"
                ? { updateBranchMethod: input.action.method }
                : {}),
            },
            (provider) => provider.updateChangeRequest,
            input,
          ).pipe(
            Effect.tap(() =>
              isLifecycleChangingAction(input.action)
                ? refreshChangeRequestLifecycle(
                    input.cwd,
                    input.reference,
                    "sourceControl.updateChangeRequest",
                  )
                : refreshLinkedChangeRequest(input.cwd, input.reference),
            ),
          ),
        ),
        { "rpc.aggregate": "source-control" },
      ),
    [WS_METHODS.sourceControlListChangeRequestTemplates]: (input) =>
      observeRpcEffect(
        WS_METHODS.sourceControlListChangeRequestTemplates,
        ownerEffect(
          WS_METHODS.sourceControlListChangeRequestTemplates,
          gitWorkflow.listChangeRequestTemplates(input),
        ),
        { "rpc.aggregate": "source-control" },
      ),
    [WS_METHODS.sourceControlCreateChangeRequest]: (input) =>
      observeRpcEffect(
        WS_METHODS.sourceControlCreateChangeRequest,
        ownerEffect(
          WS_METHODS.sourceControlCreateChangeRequest,
          Effect.gen(function* () {
            const provider = yield* resolveCapableProvider(input.cwd, {
              operation: "createChangeRequest",
              draft: input.draft,
            });
            yield* withSourceControlBodyFile(
              ctx.fileSystem,
              {
                provider: provider.kind,
                operation: "createChangeRequest",
                prefix: "ryco-change-request-body-",
                body: input.body,
              },
              (bodyFile) =>
                provider.createChangeRequest({
                  cwd: input.cwd,
                  baseRefName: input.baseRefName,
                  headSelector: input.headRefName,
                  title: input.title,
                  bodyFile,
                  ...(input.draft !== undefined ? { draft: input.draft } : {}),
                }),
            );
            const candidates = yield* provider.listChangeRequests({
              cwd: input.cwd,
              headSelector: normalizeSourceBranch(input.headRefName),
              state: "open",
              limit: 5,
              includeStackSummary: false,
            });
            const created = selectCreatedChangeRequest(candidates, input);
            if (!created) {
              return yield* new SourceControlProviderError({
                provider: provider.kind,
                operation: "createChangeRequest",
                detail:
                  "The change request was created, but it could not be found yet. Refresh the list to see it.",
              });
            }
            yield* linkCreatedChangeRequest(input.cwd, created);
            yield* gitWorkflow.invalidateRepositoryLists(input.cwd);
            return created;
          }).pipe(
            Effect.tap(() =>
              Effect.all(
                [
                  refreshLinkedWorktreeSourceControlStates({
                    cwd: input.cwd,
                    reason: "sourceControl.createChangeRequest",
                    force: true,
                  }),
                  refreshGitStatus(input.cwd),
                ],
                { concurrency: 2 },
              ),
            ),
          ),
        ),
        { "rpc.aggregate": "source-control" },
      ),
    [WS_METHODS.sourceControlLinkWorktreePullRequest]: (input) =>
      observeRpcEffect(
        WS_METHODS.sourceControlLinkWorktreePullRequest,
        ownerEffect(
          WS_METHODS.sourceControlLinkWorktreePullRequest,
          Effect.gen(function* () {
            const operation = "linkWorktreePullRequest";
            const { worktree, cwd } = yield* requireLinkableWorktree(input.worktreeId, operation);
            return yield* linkPullRequestToWorkspace({
              registry: sourceControlRegistry,
              worktree,
              cwd,
              reference: input.reference,
              operation,
              dispatch: (update) => dispatchPullRequestLinks(update, operation),
            });
          }),
        ),
        { "rpc.aggregate": "source-control" },
      ),
    [WS_METHODS.sourceControlDismissWorktreePullRequest]: (input) =>
      observeRpcEffect(
        WS_METHODS.sourceControlDismissWorktreePullRequest,
        ownerEffect(
          WS_METHODS.sourceControlDismissWorktreePullRequest,
          Effect.gen(function* () {
            const operation = "dismissWorktreePullRequest";
            const { worktree } = yield* requireLinkableWorktree(input.worktreeId, operation);
            yield* dispatchPullRequestLinks(
              { worktreeId: worktree.worktreeId, dismissals: [input.number] },
              operation,
            );
          }),
        ),
        { "rpc.aggregate": "source-control" },
      ),
    [WS_METHODS.sourceControlSetPullRequestWatch]: (input) =>
      observeRpcEffect(
        WS_METHODS.sourceControlSetPullRequestWatch,
        ownerEffect(
          WS_METHODS.sourceControlSetPullRequestWatch,
          Option.match(pullRequestWatch, {
            // Clients hide the controls without `serverConfig.pullRequestWatch`; an older
            // client or a test layer without the service still gets a plain answer.
            onNone: () =>
              Effect.fail(
                new PullRequestWatchError({
                  reason: "unsupported",
                  detail: "This node does not watch pull requests.",
                }),
              ),
            onSome: (service) => service.setWatch({ ...input, origin: "user" }),
          }),
        ),
        { "rpc.aggregate": "source-control" },
      ),
    [WS_METHODS.sourceControlCreateIssue]: (input) =>
      observeRpcEffect(
        WS_METHODS.sourceControlCreateIssue,
        ownerEffect(
          WS_METHODS.sourceControlCreateIssue,
          Effect.gen(function* () {
            const provider = yield* sourceControlRegistry.resolve({ cwd: input.cwd });
            const issue = yield* provider.createIssue({
              cwd: input.cwd,
              title: input.title,
              body: input.body,
              ...(input.labels ? { labels: input.labels } : {}),
              ...(input.assignees ? { assignees: input.assignees } : {}),
            });

            yield* publishRepositoryIssue(ctx, input.cwd, issue);
            if (!input.worktree?.enabled) {
              return { issue } as {
                readonly issue: typeof issue;
                readonly worktree?: undefined;
                readonly worktreeError?: undefined;
              };
            }

            const projectOpt = yield* projectionSnapshotQuery
              .getActiveProjectByWorkspaceRoot(input.cwd)
              .pipe(
                Effect.mapError((cause) =>
                  toGitManagerError(
                    WS_METHODS.sourceControlCreateIssue,
                    "Failed to resolve project for worktree creation.",
                    cause,
                  ),
                ),
              );
            if (Option.isNone(projectOpt)) {
              return {
                issue,
                worktreeError: `No project registered for workspace root '${input.cwd}'.`,
              };
            }
            const projectId = projectOpt.value.id;
            const worktreeBranchName = input.worktree.branchName;
            return yield* createWorktreeForProject({
              projectId,
              intent: {
                kind: "issue",
                number: issue.number,
                branchName: worktreeBranchName,
              },
            }).pipe(
              Effect.matchEffect({
                onSuccess: (worktree) => Effect.succeed({ issue, worktree }),
                onFailure: (error) =>
                  Effect.succeed({
                    issue,
                    worktreeError: error.message ?? "Failed to create worktree for issue.",
                  }),
              }),
            );
          }),
        ),
        {
          "rpc.aggregate": "source-control",
        },
      ),
    [WS_METHODS.sourceControlListIssueLabels]: ({ cwd }) =>
      observeRpcEffect(
        WS_METHODS.sourceControlListIssueLabels,
        ownerEffect(
          WS_METHODS.sourceControlListIssueLabels,
          listFromHostingProvider({
            cwd,
            empty: [],
            list: (provider) => provider.listLabels({ cwd }),
          }),
        ),
        {
          "rpc.aggregate": "source-control",
        },
      ),
    [WS_METHODS.sourceControlListIssueAssignees]: ({ cwd }) =>
      observeRpcEffect(
        WS_METHODS.sourceControlListIssueAssignees,
        ownerEffect(
          WS_METHODS.sourceControlListIssueAssignees,
          listFromHostingProvider({
            cwd,
            empty: [],
            list: (provider) => provider.listAssignees({ cwd }),
          }),
        ),
        {
          "rpc.aggregate": "source-control",
        },
      ),
    [WS_METHODS.sourceControlListWorkflowRuns]: ({
      cwd,
      pullRequestNumber,
      commitSha,
      branch,
      limit,
    }) =>
      observeRpcEffect(
        WS_METHODS.sourceControlListWorkflowRuns,
        ownerEffect(
          WS_METHODS.sourceControlListWorkflowRuns,
          listFromHostingProvider({
            cwd,
            empty: {
              provider: "unknown",
              repository: Option.none(),
              pullRequestNumber: Option.fromUndefinedOr(pullRequestNumber),
              headSha: Option.none(),
              runs: [],
            },
            // Re-resolves the (cached) provider to apply the workflow capability gate.
            list: () =>
              callSourceControlWorkflowMethod({
                cwd,
                operation: "listWorkflowRuns",
                invoke: (provider) => {
                  const method = provider.listWorkflowRuns;
                  return method?.({
                    cwd,
                    ...(pullRequestNumber !== undefined ? { pullRequestNumber } : {}),
                    ...(commitSha !== undefined ? { commitSha } : {}),
                    ...(branch !== undefined ? { branch } : {}),
                    ...(limit !== undefined ? { limit } : {}),
                  });
                },
              }),
          }),
        ),
        {
          "rpc.aggregate": "source-control",
        },
      ),
    [WS_METHODS.sourceControlGetWorkflowRunJobs]: ({ cwd, runId }) =>
      observeRpcEffect(
        WS_METHODS.sourceControlGetWorkflowRunJobs,
        ownerEffect(
          WS_METHODS.sourceControlGetWorkflowRunJobs,
          callSourceControlWorkflowMethod({
            cwd,
            operation: "getWorkflowRunJobs",
            invoke: (provider) => {
              const method = provider.getWorkflowRunJobs;
              return method?.({ cwd, runId });
            },
          }),
        ),
        {
          "rpc.aggregate": "source-control",
        },
      ),
    [WS_METHODS.sourceControlGetWorkflowJobLog]: ({ cwd, runId, jobId }) =>
      observeRpcEffect(
        WS_METHODS.sourceControlGetWorkflowJobLog,
        ownerEffect(
          WS_METHODS.sourceControlGetWorkflowJobLog,
          callSourceControlWorkflowMethod({
            cwd,
            operation: "getWorkflowJobLog",
            invoke: (provider) => {
              const method = provider.getWorkflowJobLog;
              return method?.({ cwd, runId, jobId });
            },
          }),
        ),
        {
          "rpc.aggregate": "source-control",
        },
      ),
    [WS_METHODS.sourceControlRerunWorkflow]: (input) =>
      observeRpcEffect(
        WS_METHODS.sourceControlRerunWorkflow,
        ownerEffect(
          WS_METHODS.sourceControlRerunWorkflow,
          callSourceControlWorkflowMethod({
            cwd: input.cwd,
            operation: "rerunWorkflow",
            invoke: (provider) => {
              const method = provider.rerunWorkflow;
              return method?.(input);
            },
          }).pipe(
            // Check rows of the repository's cached lists change with the rerun.
            Effect.tap(() => gitWorkflow.invalidateRepositoryLists(input.cwd)),
          ),
        ),
        {
          "rpc.aggregate": "source-control",
        },
      ),
  });
};
