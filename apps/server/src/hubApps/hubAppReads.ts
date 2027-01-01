/**
 * The reading operations of a connected app: projects, models, threads and the code they changed.
 *
 * Answers stay well under the Hub's limit: text is redacted as every external Agent Control read
 * is, and cut to a budget rather than refused.
 *
 * @module hubApps/hubAppReads
 */
import type {
  OrchestrationProjectShell,
  OrchestrationThreadShell,
  ServerProvider,
  ThreadId,
} from "@ryco/contracts";
import type {
  HubAppMessage,
  HubAppModelsListInput,
  HubAppModelsListResult,
  HubAppProjectsListInput,
  HubAppProjectsListResult,
  HubAppThreadsChangesInput,
  HubAppThreadsChangesResult,
  HubAppThreadsListInput,
  HubAppThreadsListResult,
  HubAppThreadsReadInput,
  HubAppThreadsReadResult,
  HubAppThreadsSearchInput,
  HubAppThreadsSearchResult,
  HubAppThreadsWaitInput,
  HubAppThreadsWaitResult,
} from "@ryco/contracts/hub-app-calls";
import {
  HUB_APP_MESSAGE_TEXT_MAX_CHARS,
  HUB_APP_WAIT_MAX_SECONDS,
} from "@ryco/contracts/hub-app-calls";
import { isAttachmentOnlyMessage } from "@ryco/shared/turnReply";
import { DateTime, Effect } from "effect";

import { wakeOnSubscription } from "../agentControl/eventDrivenWait.ts";
import { readThreadMessages, waitForThreads } from "../agentControl/Mcp/threadReads.ts";
import {
  readScopedShellSnapshot,
  readStubbedShellSnapshot,
} from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { failCall, HubAppFailure } from "./hubAppFailure.ts";
import { listAgents } from "./hubAppModels.ts";
import {
  allowsThread,
  boundedWaitMs,
  findThread,
  isOpenProject,
  projectCandidate,
  requireThread,
  resolveProject,
  THREAD_NOT_FOUND,
  viewThread,
  visibleProjects,
  type HubAppRequestContext,
} from "./hubAppRequest.ts";
import {
  redactText,
  threadStatus,
  toHubAppMessage,
  toHubAppProject,
  toHubAppQueue,
  toHubAppThread,
} from "./hubAppViews.ts";
import { readRun } from "./hubAppRuns.ts";
import { matchName } from "./nameMatching.ts";
import { newestFirstPage } from "./newestFirst.ts";

const LIST_LIMIT_DEFAULT = 20;
const MESSAGE_LIMIT_DEFAULT = 20;
/** The text of one page of messages, and the most one message takes of it. */
const PAGE_TEXT_CHARS = 90_000;
const MESSAGE_TEXT_CHARS = HUB_APP_MESSAGE_TEXT_MAX_CHARS;
/** The last reply of each thread a wait answers with: eight of them fit in one answer. */
const WAIT_REPLY_CHARS = 10_000;
const PATCH_CHARS = 90_000;
const CHANGED_FILES_MAX = 300;
/** What one file view request takes (`OrchestrationTurnDiffFileViewRequest`). */
const PATCH_FILES_MAX = 64;
/** Enough of a thread's newest messages to find what its agent said last. */
const LAST_REPLY_WINDOW = 10;
/** How far a wait's `asOf` lies before its reading: at worst a reply is told twice, never lost. */
const AS_OF_MARGIN_MS = 5_000;

const INVALID_CURSOR = "This cursor is not one an earlier answer gave out. Start again without it.";

export const listProjects = (context: HubAppRequestContext, input: HubAppProjectsListInput) =>
  Effect.gen(function* () {
    const open = (yield* visibleProjects(context)).filter(isOpenProject);
    const match =
      input.query === undefined ? null : matchName(input.query, open.map(projectCandidate));
    const projects =
      match === null
        ? open
        : match.kind === "match"
          ? [match.value]
          : match.kind === "ambiguous"
            ? match.choices
            : [];
    const page = newestFirstPage(projects, {
      limit: input.limit ?? LIST_LIMIT_DEFAULT,
      cursor: input.cursor,
    });
    if (page === null) return yield* failCall("invalid", INVALID_CURSOR);
    const view = {
      settings: yield* context.deps.getSettings,
      providers: yield* context.deps.getProviders,
    };
    return {
      projects: page.items.map((project) => toHubAppProject(project, view)),
      nextCursor: page.nextCursor,
    } satisfies HubAppProjectsListResult;
  });

export const listModels = (context: HubAppRequestContext, input: HubAppModelsListInput) =>
  Effect.map(context.deps.getProviders, (providers): HubAppModelsListResult =>
    listAgents(providers, input.query),
  );

const viewThreads = (
  threads: ReadonlyArray<OrchestrationThreadShell>,
  view: {
    readonly projects: ReadonlyArray<OrchestrationProjectShell>;
    readonly providers: ReadonlyArray<ServerProvider>;
  },
) => {
  const projects = new Map(view.projects.map((project) => [project.id, project] as const));
  return threads.map((thread) =>
    toHubAppThread(thread, {
      project: projects.get(thread.projectId),
      providers: view.providers,
    }),
  );
};

export const listThreads = (context: HubAppRequestContext, input: HubAppThreadsListInput) =>
  Effect.gen(function* () {
    const { deps, integration } = context;
    const filter = input.filter ?? "active";
    const paging = { limit: input.limit ?? LIST_LIMIT_DEFAULT, cursor: input.cursor };
    const providers = yield* deps.getProviders;
    const keep = (thread: OrchestrationThreadShell): boolean =>
      allowsThread(integration, thread) &&
      (filter === "archived") === (thread.archivedAt !== null) &&
      (filter !== "working" || ["working", "waiting"].includes(threadStatus(thread).status));

    const project =
      input.project === undefined ? undefined : yield* resolveProject(context, input.project);
    if (project !== undefined || integration.projectScope.kind === "selected") {
      const projectIds =
        project !== undefined
          ? [project.id]
          : integration.projectScope.kind === "selected"
            ? integration.projectScope.projectIds
            : [];
      const shell = yield* readScopedShellSnapshot(deps.projections, { projectIds });
      const page = newestFirstPage(shell.threads.filter(keep), paging);
      if (page === null) return yield* failCall("invalid", INVALID_CURSOR);
      return {
        threads: viewThreads(page.items, { projects: shell.projects, providers }),
        nextCursor: page.nextCursor,
      } satisfies HubAppThreadsListResult;
    }

    // Every project: the node's shared thread list, which holds archived threads as stubs only.
    const shell = yield* readStubbedShellSnapshot(deps.projections);
    if (filter !== "archived") {
      const page = newestFirstPage(shell.threads.filter(keep), paging);
      if (page === null) return yield* failCall("invalid", INVALID_CURSOR);
      return {
        threads: viewThreads(page.items, { projects: shell.projects, providers }),
        nextCursor: page.nextCursor,
      } satisfies HubAppThreadsListResult;
    }
    const page = newestFirstPage(
      shell.archivedThreadStubs.filter((stub) => allowsThread(integration, stub)),
      paging,
    );
    if (page === null) return yield* failCall("invalid", INVALID_CURSOR);
    const threadIds = page.items.map((stub) => stub.id);
    const full =
      threadIds.length === 0
        ? []
        : (yield* readScopedShellSnapshot(deps.projections, { threadIds })).threads;
    return {
      threads: viewThreads(
        threadIds.flatMap((id) => full.filter((thread) => thread.id === id)),
        { projects: shell.projects, providers },
      ),
      nextCursor: page.nextCursor,
    } satisfies HubAppThreadsListResult;
  });

export const readThread = (context: HubAppRequestContext, input: HubAppThreadsReadInput) =>
  Effect.gen(function* () {
    const thread = yield* requireThread(context, input.threadId);
    if (input.turnId !== undefined) {
      return {
        thread: yield* viewThread(context, thread),
        messages: [],
        nextCursor: null,
        run: yield* readRun(context, thread, input.turnId, input.includeReply === true),
      } satisfies HubAppThreadsReadResult;
    }
    const { messages, pageInfo, followUpQueue } = yield* readThreadMessages(
      context.deps.projections,
      {
        threadId: thread.id,
        limit: input.messageLimit ?? MESSAGE_LIMIT_DEFAULT,
        cursor: input.cursor,
      },
    ).pipe(
      Effect.mapError((error) =>
        error.reason.includes("cursor") ? new HubAppFailure("invalid", INVALID_CURSOR) : error,
      ),
    );
    // The newest keep their text; what is left of the budget goes to the older ones.
    const perMessage = Math.min(MESSAGE_TEXT_CHARS, input.maxCharsPerMessage ?? MESSAGE_TEXT_CHARS);
    const queue =
      input.cursor === undefined
        ? toHubAppQueue(followUpQueue, context.integration.integrationId)
        : undefined;
    let remaining =
      PAGE_TEXT_CHARS - (queue?.messages ?? []).reduce((chars, { text }) => chars + text.length, 0);
    const newestFirst: Array<HubAppMessage> = [];
    for (const message of messages.toReversed()) {
      const view = toHubAppMessage(message, Math.min(perMessage, remaining));
      remaining -= view.text.length;
      newestFirst.push(view);
    }
    return {
      thread: yield* viewThread(context, thread),
      ...(queue === undefined ? {} : { queue }),
      messages: newestFirst.toReversed(),
      nextCursor: pageInfo.hasMoreBefore ? pageInfo.oldestCursor : null,
    } satisfies HubAppThreadsReadResult;
  });

export const searchThreads = (context: HubAppRequestContext, input: HubAppThreadsSearchInput) =>
  Effect.gen(function* () {
    const { deps, integration } = context;
    const limit = input.limit ?? LIST_LIMIT_DEFAULT;
    const project =
      input.project === undefined ? undefined : yield* resolveProject(context, input.project);
    const scopes =
      project !== undefined
        ? [project.id]
        : integration.projectScope.kind === "all"
          ? [undefined]
          : (yield* visibleProjects(context)).map(({ id }) => id);
    // A selected scope searches each of its projects, then merges them newest first.
    const found = (yield* Effect.forEach(
      scopes,
      (projectId) =>
        deps.projections.searchThreadMessages({
          query: input.query,
          limit,
          ...(projectId === undefined ? {} : { projectId }),
        }),
      { concurrency: 4 },
    ))
      .flat()
      .toSorted((left, right) => right.timestamp.localeCompare(left.timestamp))
      .slice(0, limit);
    const threadIds = [...new Set(found.map((match) => match.threadId))];
    const threads =
      threadIds.length === 0
        ? []
        : (yield* readScopedShellSnapshot(deps.projections, { threadIds })).threads;
    const titles = new Map(threads.map((thread) => [thread.id, thread.title] as const));
    return {
      matches: found.map((match) => ({
        threadId: match.threadId,
        title: titles.get(match.threadId) ?? null,
        snippet: redactText(match.snippet),
        at: match.timestamp,
      })),
    } satisfies HubAppThreadsSearchResult;
  });

/**
 * What the thread's agent said last, when it said anything lately. With `sinceMs`, only when it
 * was written or went on being written from then on: the caller has the rest.
 */
const readLastReply = (
  context: HubAppRequestContext,
  threadId: ThreadId,
  sinceMs: number | undefined,
) =>
  readThreadMessages(context.deps.projections, {
    threadId,
    limit: LAST_REPLY_WINDOW,
    cursor: undefined,
  }).pipe(
    Effect.map(({ messages }) => {
      const reply = messages.findLast(
        (message) => message.role === "assistant" && !isAttachmentOnlyMessage(message),
      );
      if (reply === undefined) return null;
      const changedAt = Math.max(Date.parse(reply.createdAt), Date.parse(reply.updatedAt));
      // A time that cannot be read never hides a reply.
      return sinceMs !== undefined && changedAt < sinceMs
        ? null
        : toHubAppMessage(reply, WAIT_REPLY_CHARS);
    }),
    Effect.orElseSucceed(() => null),
  );

export const waitThreads = (context: HubAppRequestContext, input: HubAppThreadsWaitInput) =>
  Effect.gen(function* () {
    const { deps, integration } = context;
    const ids = [...new Set(input.threadIds)];
    yield* Effect.forEach(ids, (threadId) => requireThread(context, threadId), { discard: true });
    const { visible, timedOut } = yield* waitForThreads(
      deps.projections,
      {
        ids,
        timeoutMs: yield* boundedWaitMs(
          context,
          (input.timeoutSeconds ?? HUB_APP_WAIT_MAX_SECONDS) * 1_000,
        ),
        settled: (thread) => threadStatus(thread).status !== "working",
      },
      // Before each check: blocking the app, turning connected apps off or taking a project away
      // ends the wait.
      Effect.map(
        deps.integrations.revalidate(integration.integrationId),
        (current) => (thread: OrchestrationThreadShell) => allowsThread(current, thread),
      ),
      {
        domainEvents: deps.domainEvents,
        extra: [
          wakeOnSubscription(
            deps.integrations.subscribeChanges,
            (changed) => changed === integration.integrationId,
          ),
        ],
      },
    );
    // Taken before the replies are read, and a little earlier still: a reply written meanwhile,
    // or one whose last words are not in the read model yet, is told again next time.
    const asOf = DateTime.formatIso(
      DateTime.subtract(yield* DateTime.now, { milliseconds: AS_OF_MARGIN_MS }),
    );
    const since = input.since === undefined ? Number.NaN : Date.parse(input.since);
    const sinceMs = Number.isNaN(since) ? undefined : since;
    const threads = (yield* Effect.forEach(
      ids,
      (threadId) =>
        Effect.gen(function* () {
          const shell = yield* findThread(context, threadId);
          if (shell === null || !visible(shell)) return [];
          return [
            {
              thread: yield* viewThread(context, shell),
              lastReply: yield* readLastReply(context, threadId, sinceMs),
            },
          ];
        }),
      { concurrency: 4 },
    )).flat();
    if (threads.length === 0) return yield* failCall("not-found", THREAD_NOT_FOUND);
    return { threads, timedOut, asOf } satisfies HubAppThreadsWaitResult;
  });

/** The patch up to the last whole line within `maxChars`, its cut said by the caller. */
export const cutAtLine = (patch: string, maxChars: number): string => {
  if (patch.length <= maxChars) return patch;
  const end = patch.lastIndexOf("\n", maxChars - 1);
  return end < 0 ? "" : patch.slice(0, end + 1);
};

/** A file named itself, or under a folder named with a closing `/`. */
const isAmongPaths = (path: string, paths: ReadonlyArray<string>): boolean =>
  paths.some((named) => {
    const wanted = named.replace(/^\.\//u, "");
    return wanted.endsWith("/") ? path.startsWith(wanted) : path === wanted;
  });

export const readChanges = (context: HubAppRequestContext, input: HubAppThreadsChangesInput) =>
  Effect.gen(function* () {
    const { deps } = context;
    const thread = yield* requireThread(context, input.threadId);
    const view = yield* viewThread(context, thread);
    const nothing: HubAppThreadsChangesResult = {
      thread: view,
      files: [],
      patch: "",
      truncated: false,
    };
    if (deps.diffs === undefined || deps.projections.getThreadWindow === undefined) {
      return yield* failCall("failed", "This device cannot read code changes.");
    }
    const { diffs } = deps;
    const window = yield* deps.projections.getThreadWindow({
      threadId: thread.id,
      limits: { messages: 1, proposedPlans: 1, activities: 1, checkpoints: 10 },
    });
    const latest = window.thread.checkpoints.findLast(
      (checkpoint) => checkpoint.status === "ready" && checkpoint.checkpointTurnCount > 0,
    );
    if (latest === undefined) return nothing;

    const readDiff = (fileView?: Parameters<typeof diffs.getFullThreadDiff>[0]["fileView"]) =>
      diffs
        .getFullThreadDiff({
          threadId: thread.id,
          toTurnCount: latest.checkpointTurnCount,
          ...(fileView === undefined ? {} : { fileView }),
        })
        .pipe(
          Effect.catch(() =>
            failCall(
              "failed",
              "Ryco could not read this thread's changes. Its worktree may be gone; look at it in Ryco on the device.",
            ),
          ),
        );
    // The file list first, then the patches that fit: a long diff is never sent around whole.
    const index = (yield* readDiff({ kind: "index", offset: 0, limit: CHANGED_FILES_MAX }))
      .fileView;
    const indexed = index?.files ?? [];
    if (indexed.length === 0) return nothing;
    const { paths } = input;
    const files =
      paths === undefined ? indexed : indexed.filter((file) => isAmongPaths(file.path, paths));
    const listed = files.map((file) => ({
      path: file.path,
      additions: file.binary === true ? null : file.additions,
      deletions: file.binary === true ? null : file.deletions,
    }));
    // More files changed than the list holds: it is not all of them.
    const listCut = (index?.fileCount ?? indexed.length) > indexed.length;
    if (input.summary === true || files.length === 0) {
      return { thread: view, files: listed, patch: "", truncated: listCut };
    }

    const shown: Array<number> = [];
    let planned = 0;
    for (const file of files) {
      if (shown.length >= PATCH_FILES_MAX || planned >= PATCH_CHARS) break;
      shown.push(file.index);
      planned += file.patchChars;
    }
    const patches = (yield* readDiff({ kind: "files", indices: shown })).fileView?.patches ?? [];
    const whole = patches
      .toSorted((left, right) => left.index - right.index)
      .map(({ patch }) => (patch.endsWith("\n") ? patch : `${patch}\n`))
      .join("");
    const cut = cutAtLine(whole, PATCH_CHARS);
    return {
      thread: view,
      files: listed,
      patch: redactText(cut),
      truncated: cut.length < whole.length || patches.length < files.length || listCut,
    } satisfies HubAppThreadsChangesResult;
  });
