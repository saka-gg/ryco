/**
 * Jira work items, loaded on first use: the REST client and its mapping
 * (`JiraWorkItemService.ts`) load through `import()` when a checkout's work item panel, the Issues
 * page or an agent's issue tool first reads Jira, so they stay off the boot path
 * (serverBundleBoundaries.test.ts).
 *
 * @module JiraWorkItemServiceDeferred
 */
import { Effect, Layer } from "effect";

import { onFirstUse } from "../onFirstUse.ts";
import type { make } from "./JiraWorkItemService.ts";
import { JiraWorkItemService } from "./JiraWorkItemServiceTag.ts";

/** What the service is built with, captured when this layer is built. */
type JiraWorkItemServices = Effect.Services<ReturnType<typeof make>>;

export const JiraWorkItemServiceDeferredLive = Layer.effect(
  JiraWorkItemService,
  Effect.gen(function* () {
    const services = yield* Effect.context<JiraWorkItemServices>();
    const jira = yield* onFirstUse(
      Effect.promise(() => import("./JiraWorkItemService.ts")).pipe(
        Effect.flatMap((module) => module.make()),
        Effect.provideContext(services),
      ),
    );
    return JiraWorkItemService.of({
      list: (input) => Effect.flatMap(jira, (service) => service.list(input)),
      listProjects: (input) => Effect.flatMap(jira, (service) => service.listProjects(input)),
      search: (input) => Effect.flatMap(jira, (service) => service.search(input)),
      get: (input) => Effect.flatMap(jira, (service) => service.get(input)),
      addComment: (input) => Effect.flatMap(jira, (service) => service.addComment(input)),
      editComment: (input) => Effect.flatMap(jira, (service) => service.editComment(input)),
      update: (input) => Effect.flatMap(jira, (service) => service.update(input)),
      listTransitions: (input) => Effect.flatMap(jira, (service) => service.listTransitions(input)),
      transition: (input) => Effect.flatMap(jira, (service) => service.transition(input)),
    });
  }),
);
