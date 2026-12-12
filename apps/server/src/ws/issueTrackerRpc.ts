import { Effect, Option } from "effect";
import { IssueTrackerError, LinearConnectionError, WS_METHODS } from "@ryco/contracts";
import type { IssueTrackerServiceShape } from "../issueTracker/IssueTrackerServiceTag.ts";
import type { LinearServiceShape } from "../linear/LinearServiceTag.ts";
import { issueChangeFeed, publishTrackerIssue } from "./issueChanges.ts";
import { defineWsHandlers, type WsRpcContext } from "./context.ts";

export function makeIssueTrackerHandlers(ctx: WsRpcContext) {
  const issues: Effect.Effect<IssueTrackerServiceShape, IssueTrackerError> = Option.match(
    ctx.issueTracker,
    {
      onNone: () =>
        Effect.fail(
          new IssueTrackerError({
            operation: "issues",
            detail: "Issues are unavailable on this node.",
          }),
        ),
      onSome: Effect.succeed,
    },
  );
  const linear: Effect.Effect<LinearServiceShape, LinearConnectionError> = Option.match(
    ctx.linear,
    {
      onNone: () =>
        Effect.fail(
          new LinearConnectionError({
            operation: "linear",
            detail: "Linear is unavailable on this node.",
          }),
        ),
      onSome: Effect.succeed,
    },
  );
  return defineWsHandlers({
    [WS_METHODS.issuesSubscribeChanges]: ({ scope }) =>
      ctx.ownerStream(
        WS_METHODS.issuesSubscribeChanges,
        issueChangeFeed(ctx.sourceControlRegistry, ctx).subscribe(scope),
      ),
    [WS_METHODS.issuesList]: (input) =>
      ctx.ownerEffect(
        WS_METHODS.issuesList,
        issues.pipe(Effect.flatMap((service) => service.list(input))),
      ),
    [WS_METHODS.issuesGet]: (input) =>
      ctx.ownerEffect(
        WS_METHODS.issuesGet,
        issues.pipe(Effect.flatMap((service) => service.get(input))),
      ),
    [WS_METHODS.issuesAddComment]: (input) =>
      ctx.ownerEffect(
        WS_METHODS.issuesAddComment,
        issues.pipe(
          Effect.flatMap((service) => service.addComment(input)),
          Effect.tap((result) =>
            publishTrackerIssue(ctx, {
              projectId: input.projectId,
              ref: { tracker: result.tracker, key: result.key },
            }),
          ),
        ),
      ),
    [WS_METHODS.linearGetConnection]: () =>
      ctx.ownerEffect(
        WS_METHODS.linearGetConnection,
        linear.pipe(Effect.flatMap((service) => service.getConnection)),
      ),
    // The key goes straight to the node's secret store; it is never echoed back.
    [WS_METHODS.linearSaveApiKey]: (input) =>
      ctx.ownerEffect(
        WS_METHODS.linearSaveApiKey,
        linear.pipe(Effect.flatMap((service) => service.saveApiKey(input))),
      ),
    [WS_METHODS.linearRemoveApiKey]: () =>
      ctx.ownerEffect(
        WS_METHODS.linearRemoveApiKey,
        linear.pipe(Effect.flatMap((service) => service.removeApiKey)),
      ),
  });
}
