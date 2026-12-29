import { captureReviewedSendReadiness } from "@ryco/client-runtime/state/composer";
import {
  createThreadForkAttemptController,
  createThreadForkKey,
  defaultThreadForkBaseRef,
  resolveThreadForkApi,
  THREAD_FORK_COPY,
  threadForkBoundaryQuote,
  threadForkReplyExcerpt,
  threadForkShellPorts,
  type ThreadForkAttemptController,
  type ThreadForkDestinationKind,
  type ThreadForkWorktreeStartKind,
} from "@ryco/client-runtime/state/threads";
import type { MessageId, ThreadId } from "@ryco/contracts";
import { isChatProject } from "@ryco/shared/projectKind";

import type { TopicSource } from "../../bridge/implement.ts";
import { derived, subscribeAll } from "../../bridge/source.ts";
import {
  recordRepositoryFailure,
  recordRepositoryStatus,
  UNKNOWN_REPOSITORY_STATUS,
  type RepositoryStatusSnapshot,
} from "../newTask/model/repositoryStatus.ts";
import { watchRepositoryStatus } from "../newTask/repositoryWatch.ts";
import type { threadContract, ThreadParams, WireForkOption } from "./contract.ts";
import { forkOffered } from "./forkOffer.ts";
import {
  buildForkSheetSource,
  deriveForkSheetModel,
  initialForkSheetSelection,
} from "./model/forkDestinationModel.ts";
import { createThreadReader, type ThreadReader } from "./reader.ts";
import type { ThreadServices } from "./services.ts";
import { threadTexts } from "./texts.ts";

type ForkTopic = (typeof threadContract)["topics"]["fork"];
type ForkParams = ThreadParams & { readonly messageId: string };
type Repository = RepositoryStatusSnapshot<{ readonly cwd: string }>;

/** One open fork form. */
export interface ForkSession {
  readonly controller: ThreadForkAttemptController;
  readonly name: string;
  readonly repository: Repository | null;
  readonly forkedThreadId: ThreadId | null;
  readonly nameProblem: string | null;
}

const sessionKey = (reader: ThreadReader, messageId: string) =>
  JSON.stringify([reader.key, messageId]);

const DESTINATION_ICONS: Record<ThreadForkDestinationKind, string> = {
  "current-checkout": "folder",
  "new-worktree": "arrow.triangle.branch",
  "new-chat": "text.bubble",
};

/** The form as it stands: what the topic shows and what a submit sends. */
function createForkModel(services: ThreadServices, reader: ThreadReader, messageId: string) {
  type SourceInput = Parameters<typeof buildForkSheetSource>[0];
  const sourceOf = derived(
    ({
      thread,
      isTemporary,
      ...input
    }: Omit<SourceInput, "thread"> & {
      readonly thread: Omit<NonNullable<SourceInput["thread"]>, "isTemporary"> | null;
      readonly isTemporary: boolean;
    }) => buildForkSheetSource({ ...input, thread: thread && { ...thread, isTemporary } }),
  );
  return (session: ForkSession) => {
    const view = reader.read();
    const { chrome } = view;
    const message = chrome?.messages.find(({ id }) => id === messageId);
    return {
      view,
      model: deriveForkSheetModel({
        source: sourceOf({
          project: view.project,
          repository: session.repository?.read ?? UNKNOWN_REPOSITORY_STATUS,
          serverConfig: view.config,
          thread: chrome ?? null,
          // A temporary chat has nowhere else to go: its copy stays in the same checkout.
          isTemporary: view.summary?.temporary !== undefined,
          turnId: message?.turnId ?? null,
        }),
        snapshot: session.controller.getSnapshot(),
        ready: forkOffered(services, reader, view),
      }),
    };
  };
}

export function editFork(
  services: ThreadServices,
  payload: ForkParams & {
    readonly destination: string | null;
    readonly start: string | null;
    readonly baseRef: string | null;
  },
): void {
  const reader = createThreadReader(services, payload);
  const session = services.overlays.forks.get(sessionKey(reader, payload.messageId));
  if (session === undefined) return;
  const { model } = createForkModel(services, reader, payload.messageId)(session);
  const destination = model.destinations.find(
    ({ enabled, kind }) => enabled && kind === payload.destination,
  );
  const start = model.worktreeStarts.find(({ enabled, kind }) => enabled && kind === payload.start);
  session.controller.select({
    ...(destination === undefined ? {} : { destination: destination.kind }),
    ...(start === undefined
      ? {}
      : { worktreeStart: start.kind satisfies ThreadForkWorktreeStartKind }),
    ...(payload.baseRef === null ? {} : { baseRef: payload.baseRef }),
  });
}

/** False when it cannot be sent right now; the form says why. */
export function submitFork(
  services: ThreadServices,
  payload: ForkParams & { readonly name: string },
): boolean {
  const reader = createThreadReader(services, payload);
  const { forks } = services.overlays;
  const key = sessionKey(reader, payload.messageId);
  const session = forks.get(key);
  if (session === undefined) return false;
  const { model } = createForkModel(services, reader, payload.messageId)(session);
  if (!model.canSubmit) return false;
  forks.set(key, { ...session, name: payload.name.trim() });
  session.controller.submit(model.selection);
  return true;
}

export function forkTopic(services: ThreadServices, params: ForkParams): TopicSource<ForkTopic> {
  const reader = createThreadReader(services, params);
  const { environmentId, threadId } = reader;
  const messageId = params.messageId as MessageId;
  const key = sessionKey(reader, messageId);
  const { forks } = services.overlays;
  const readModel = createForkModel(services, reader, messageId);
  const excerptOf = derived(
    ({ messages }: { readonly messages: Parameters<typeof threadForkBoundaryQuote>[0] }) =>
      threadForkReplyExcerpt(threadForkBoundaryQuote(messages, messageId)),
  );
  const patch = (fields: Partial<ForkSession>) => {
    const session = forks.get(key);
    if (session !== undefined) forks.set(key, { ...session, ...fields });
  };

  /** The machine names a fork itself; the reader's own name follows as a rename. */
  const opened = async (forkedThreadId: ThreadId) => {
    const name = forks.get(key)?.name ?? "";
    let nameProblem: string | null = null;
    if (name.length > 0) {
      try {
        await services.actions.renameThread(
          services.requireApi(environmentId),
          forkedThreadId,
          name,
        );
      } catch {
        nameProblem = threadTexts.read()("fork.renameFailed");
      }
    }
    patch({ forkedThreadId, nameProblem });
  };

  const { chrome, project } = reader.read();
  const sourceBranch = chrome?.branch ?? null;
  const initial: ForkSession = {
    controller: createThreadForkAttemptController({
      boundary: { environmentId, sourceThreadId: threadId, sourceMessageId: messageId },
      initialSelection: initialForkSheetSelection({ isChat: isChatProject(project), sourceBranch }),
      defaultBaseRef: defaultThreadForkBaseRef(sourceBranch),
      ports: {
        mintKey: () => createThreadForkKey(() => services.newId().replaceAll("-", "")),
        captureReadiness: () =>
          captureReviewedSendReadiness(
            environmentId,
            () => services.supervisor.read(environmentId),
            THREAD_FORK_COPY.connectionChanged,
          ),
        resolveApi: () => resolveThreadForkApi(() => services.requireApi(environmentId)),
        ...threadForkShellPorts(environmentId),
      },
      onForked: (result) => void opened(result.threadId),
    }),
    name: "",
    repository: null,
    forkedThreadId: null,
    nameProblem: null,
  };

  return {
    read: () => {
      const session = forks.get(key) ?? initial;
      const { view, model } = readModel(session);
      const t = threadTexts.read();
      const option = (
        selected: string | null,
        icon: string | null,
        entry: (typeof model)["destinations" | "worktreeStarts"][number],
      ): WireForkOption => ({
        id: entry.kind,
        label: entry.label,
        detail: entry.disabledReason ?? entry.description,
        icon,
        selected: entry.kind === selected,
        enabled: model.editable && entry.enabled,
      });
      return {
        state: {
          title: THREAD_FORK_COPY.dialogTitle,
          description: THREAD_FORK_COPY.dialogDescription,
          sourceTitle: view.chrome?.title ?? "",
          excerpt: excerptOf({ messages: view.chrome?.messages ?? [] }),
          nameLabel: t("fork.name"),
          namePlaceholder: t("fork.namePlaceholder"),
          destinationLabel: THREAD_FORK_COPY.destinationHeading,
          destinations: model.destinations.map((entry) =>
            option(model.destination, DESTINATION_ICONS[entry.kind], entry),
          ),
          startLabel: THREAD_FORK_COPY.worktreeStartHeading,
          starts: model.worktreeStarts.map((entry) => option(model.worktreeStart, null, entry)),
          baseRef: model.showBaseRef ? model.baseRef : null,
          editable: model.editable,
          canSubmit: model.canSubmit,
          busy: model.busy || session.forkedThreadId !== null,
          submitLabel: model.actionLabel,
          canDismiss: model.canDismiss,
          notice: model.notice && {
            title: model.notice.title,
            message: [model.notice.message, model.notice.detail]
              .filter((line) => line !== null)
              .join("\n"),
            warning: model.notice.tone === "warning",
          },
          problem:
            model.selectionError ?? (model.notReady ? THREAD_FORK_COPY.connectionChanged : null),
          providerNote: THREAD_FORK_COPY.providerNote,
          forkedThreadId: session.forkedThreadId,
          nameProblem: session.nameProblem,
        },
        lists: {},
      };
    },
    subscribe: (onChange) => {
      forks.set(key, initial);
      const release = reader.retain(false);
      const { controller } = initial;
      const stop = subscribeAll(
        [reader.subscribe, forks.subscribe, controller.subscribe, threadTexts.subscribe],
        onChange,
      );
      // Git is read where a new worktree would come from. A chat's folder never is one.
      const api = services.readApi(environmentId);
      const cwd = project && !isChatProject(project) ? project.cwd : null;
      const scope = { cwd: cwd ?? "" };
      const stopWatching =
        api === undefined || cwd === null
          ? null
          : watchRepositoryStatus(api, cwd, {
              status: (status) => patch({ repository: recordRepositoryStatus(scope, status) }),
              failure: (error) =>
                patch({
                  repository: recordRepositoryFailure(
                    forks.get(key)?.repository ?? null,
                    scope,
                    error,
                  ),
                }),
            });
      controller.start();
      return () => {
        controller.stop();
        stopWatching?.();
        stop();
        release();
        forks.set(key, undefined);
      };
    },
  };
}
