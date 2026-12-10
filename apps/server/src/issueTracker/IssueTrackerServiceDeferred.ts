/**
 * The Issues page's tracker, loaded on first use: the per-source reads and their mapping
 * (`IssueTrackerService.ts`, `issueTrackerMapping.ts`) load through `import()` when the Issues
 * page or an agent's issue tool first reads issues, so they stay off the boot path
 * (serverBundleBoundaries.test.ts).
 *
 * @module issueTracker/IssueTrackerServiceDeferred
 */
import { Effect, Layer } from "effect";

import type { JiraWorkItemService } from "../atlassian/JiraWorkItemServiceTag.ts";
import type { LinearService } from "../linear/LinearServiceTag.ts";
import { onFirstUse } from "../onFirstUse.ts";
import type { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import type { ProjectAtlassianLinkRepository } from "../persistence/Services/ProjectAtlassianLinks.ts";
import type { SourceControlProviderRegistry } from "../sourceControl/SourceControlProviderRegistry.ts";
import { IssueTrackerService } from "./IssueTrackerServiceTag.ts";

export const makeIssueTrackerServiceDeferred = Effect.gen(function* () {
  const services = yield* Effect.context<
    | ProjectionSnapshotQuery
    | SourceControlProviderRegistry
    | ProjectAtlassianLinkRepository
    | JiraWorkItemService
    | LinearService
  >();
  const tracker = yield* onFirstUse(
    Effect.promise(() => import("./IssueTrackerService.ts")).pipe(
      Effect.flatMap((module) => module.make()),
      Effect.provideContext(services),
    ),
  );
  return IssueTrackerService.of({
    list: (input) => Effect.flatMap(tracker, (service) => service.list(input)),
    get: (input) => Effect.flatMap(tracker, (service) => service.get(input)),
    addComment: (input) => Effect.flatMap(tracker, (service) => service.addComment(input)),
  });
});

export const IssueTrackerServiceDeferredLive = Layer.effect(
  IssueTrackerService,
  makeIssueTrackerServiceDeferred,
);
