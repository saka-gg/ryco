import type {
  IssueChange,
  IssueChangeScope,
  IssuesGetInput,
  ProjectId,
  SourceControlIssueSummary,
} from "@ryco/contracts";
import { Effect, Option } from "effect";
import { makeChangeFeed } from "../changeFeed.ts";
import {
  isRepositoryTracker,
  repositoryTrackerKind,
} from "../issueTracker/repositoryTrackerKind.ts";
import type { WsRpcContext } from "./context.ts";

// The registry belongs to one node. The socket context is used only while
// publishing, never stored in the queue or sent to peers.
type Hint = Exclude<IssueChange, { kind: "resync" }>;
const byServer = new WeakMap<object, ReturnType<typeof makeChangeFeed<IssueChange>>>();

export function issueChangeFeed(server: object, socket: object) {
  let existing = byServer.get(server);
  if (!existing) {
    existing = makeChangeFeed<IssueChange>({
      backlog: 128,
      scopedPositions: true,
      reset: ({ feed, sequence }) => ({ kind: "resync", feed, sequence }),
    });
    byServer.set(server, existing);
  }
  const feed = existing;
  return {
    subscribe: (scope: IssueChangeScope) =>
      feed.changes((change, origin) => {
        if (change.kind === "resync") return true;
        // A writer already handles its reply. Other surfaces still need the hint.
        if (origin === socket && change.kind === scope.kind) return false;
        if (scope.kind === "repository") return change.cwd === scope.cwd;
        if (change.kind === "repository")
          return scope.kind === "tracker" && change.cwd === scope.cwd;
        if (scope.kind === "jira")
          return change.ref.tracker === "jira" && scope.projectId === change.projectId;
        if (change.ref.tracker === "linear") return true;
        // A project may move while an older checkout is still open elsewhere.
        // If a repository lookup failed, keep the project-level invalidation.
        return (
          scope.projectId === change.projectId &&
          (change.cwd === undefined || scope.cwd === change.cwd)
        );
      }),
    publish: (hint: Hint) =>
      feed.publish(
        JSON.stringify([
          hint.kind,
          hint.kind === "repository" ? null : hint.projectId,
          hint.cwd,
          hint.ref.tracker,
          hint.ref.key,
        ]),
        hint,
        socket,
      ),
  };
}

export function publishRepositoryIssue(
  ctx: WsRpcContext,
  cwd: string,
  issue: Pick<SourceControlIssueSummary, "provider" | "number">,
) {
  const tracker = repositoryTrackerKind(issue.provider);
  return tracker
    ? issueChangeFeed(ctx.sourceControlRegistry, ctx).publish({
        kind: "repository",
        cwd,
        ref: { tracker, key: String(issue.number) },
      })
    : Effect.void;
}

export function publishTrackerIssue(ctx: WsRpcContext, input: IssuesGetInput) {
  const { projectId, ref } = input;
  const feed = issueChangeFeed(ctx.sourceControlRegistry, ctx);
  if (!isRepositoryTracker(ref.tracker)) return feed.publish({ kind: "tracker", projectId, ref });
  // Only repository issues also appear in the checkout-based explorer.
  return ctx.projectionSnapshotQuery.getProjectShellById(projectId).pipe(
    Effect.orElseSucceed(() => Option.none()),
    Effect.flatMap((project) =>
      feed.publish({
        kind: "tracker",
        projectId,
        ref,
        ...(Option.isSome(project) ? { cwd: project.value.workspaceRoot } : {}),
      }),
    ),
  );
}

export function publishJiraIssue(
  ctx: WsRpcContext,
  input: { readonly projectId?: ProjectId | undefined; readonly key: string },
) {
  // The legacy cwd-only form does not identify a registered Jira project.
  if (!input.projectId || input.key.length > 64) return Effect.void;
  return issueChangeFeed(ctx.sourceControlRegistry, ctx).publish({
    kind: "jira",
    projectId: input.projectId,
    ref: { tracker: "jira", key: input.key },
  });
}
