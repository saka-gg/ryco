/**
 * One issue tracker over every source a project has: its repository's host
 * (GitHub, GitLab, Forgejo, Azure DevOps, Bitbucket through the existing
 * source-control providers), its Jira link (`JiraWorkItemService`) and the
 * node's Linear connection (`LinearService`). Each source is read on its own,
 * so one that is not set up or fails reports that beside the others' rows.
 */
import {
  IssueTrackerError,
  type IssueDetail,
  type IssueSummary,
  type IssueTrackerKind,
  type IssueTrackerSource,
  type IssuesAddCommentInput,
  type IssuesGetInput,
  type IssuesListInput,
  type IssuesListResult,
  type OrchestrationProjectShell,
  type ProjectId,
  type RepositoryIssueTrackerKind,
} from "@ryco/contracts";
import { Context, Effect, Layer, Option } from "effect";

import { JiraWorkItemService } from "../atlassian/JiraWorkItemService.ts";
import { LinearService } from "../linear/LinearService.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ProjectAtlassianLinkRepository } from "../persistence/Services/ProjectAtlassianLinks.ts";
import type { SourceControlProviderHandle } from "../sourceControl/SourceControlProviderRegistry.ts";
import { SourceControlProviderRegistry } from "../sourceControl/SourceControlProviderRegistry.ts";
import {
  isRepositoryTracker,
  mapRepositoryIssueDetail,
  mapRepositoryIssueSummary,
  mapWorkItemDetail,
  mapWorkItemSummary,
  matchesStateFilter,
  mergeIssueLists,
  parseRepositoryIssueNumber,
  repositoryStateFilter,
  repositoryTrackerKind,
  sanitizeIssueListLimit,
} from "./issueTrackerMapping.ts";

export interface IssueTrackerServiceShape {
  readonly list: (input: IssuesListInput) => Effect.Effect<IssuesListResult, IssueTrackerError>;
  readonly get: (input: IssuesGetInput) => Effect.Effect<IssueDetail, IssueTrackerError>;
  readonly addComment: (
    input: IssuesAddCommentInput,
  ) => Effect.Effect<IssueDetail, IssueTrackerError>;
}

export class IssueTrackerService extends Context.Service<
  IssueTrackerService,
  IssueTrackerServiceShape
>()("ryco/issueTracker/IssueTrackerService") {}

function trackerError(
  operation: string,
  detail: string,
  options: { readonly tracker?: IssueTrackerKind; readonly cause?: unknown } = {},
): IssueTrackerError {
  return new IssueTrackerError({
    operation,
    detail,
    ...(options.tracker ? { tracker: options.tracker } : {}),
    ...(options.cause !== undefined ? { cause: options.cause } : {}),
  });
}

/** One source's contribution to a list read. */
interface SourceRead {
  readonly source: IssueTrackerSource;
  readonly issues: ReadonlyArray<IssueSummary>;
}

const unconfigured = (tracker: IssueTrackerKind, label: string, detail: string): SourceRead => ({
  source: { tracker, label, status: "unconfigured", detail },
  issues: [],
});

function repositoryLabel(project: OrchestrationProjectShell): string | null {
  const identity = project.repositoryIdentity;
  if (!identity) return null;
  if (identity.owner && identity.name) return `${identity.owner}/${identity.name}`;
  return identity.displayName ?? identity.name ?? null;
}

export const make = Effect.fn("makeIssueTrackerService")(function* () {
  const projections = yield* ProjectionSnapshotQuery;
  const sourceControl = yield* SourceControlProviderRegistry;
  const atlassianLinks = yield* ProjectAtlassianLinkRepository;
  const jira = yield* JiraWorkItemService;
  const linear = yield* LinearService;

  const loadProject = (operation: string, projectId: ProjectId) =>
    projections.getProjectShellById(projectId).pipe(
      Effect.mapError((cause) =>
        trackerError(operation, "The project could not be read.", { cause }),
      ),
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(trackerError(operation, "The project was not found.")),
          onSome: Effect.succeed,
        }),
      ),
    );

  /** The project's repository host, when it has a recognized one. */
  const resolveRepository = (project: OrchestrationProjectShell) =>
    sourceControl.resolveHandle({ cwd: project.workspaceRoot }).pipe(
      Effect.map((handle) => {
        const tracker = repositoryTrackerKind(handle.provider.kind);
        return tracker ? { tracker, handle } : null;
      }),
      Effect.orElseSucceed(() => null),
    );

  const readRepository = (
    project: OrchestrationProjectShell,
    input: IssuesListInput,
    limit: number,
  ): Effect.Effect<SourceRead | null> =>
    Effect.gen(function* () {
      const repository = yield* resolveRepository(project);
      if (!repository) return null;
      const { tracker, handle } = repository;
      if (input.trackers && !input.trackers.includes(tracker)) return null;
      const scope = repositoryLabel(project);
      const label = scope ?? project.title;
      const state = repositoryStateFilter(input.state);
      const query = input.query?.trim();
      const cwd = project.workspaceRoot;
      const context = handle.context ? { context: handle.context } : {};
      if (state === null) {
        return { source: { tracker, label, status: "ready" as const }, issues: [] };
      }
      const rows = yield* (
        query
          ? handle.provider.searchIssues({ cwd, ...context, query, limit })
          : handle.provider.listIssues({ cwd, ...context, state, limit })
      ).pipe(Effect.result);
      if (rows._tag === "Failure") {
        return {
          source: { tracker, label, status: "error" as const, detail: rows.failure.detail },
          issues: [],
        };
      }
      return {
        source: { tracker, label, status: "ready" as const },
        issues: rows.success
          .map((issue) => mapRepositoryIssueSummary(tracker, issue, scope))
          .filter((issue) => matchesStateFilter(issue, input.state)),
      };
    });

  const readJira = (input: IssuesListInput, limit: number): Effect.Effect<SourceRead | null> =>
    Effect.gen(function* () {
      if (input.trackers && !input.trackers.includes("jira")) return null;
      const link = yield* atlassianLinks
        .getByProjectId({ projectId: input.projectId })
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(link) || !link.value.jiraConnectionId) {
        // Only an explicit ask reports Jira as missing; otherwise a project without it shows nothing.
        return input.trackers?.includes("jira")
          ? unconfigured("jira", "Jira", "Link this project to Jira in its settings.")
          : null;
      }
      const keys = link.value.jiraProjectKeys.filter((key) => key.trim().length > 0);
      const label = keys.length > 0 ? `Jira · ${keys.join(", ")}` : "Jira";
      if (keys.length === 0) {
        return unconfigured("jira", label, "Pick the Jira projects in this project's settings.");
      }
      const query = input.query?.trim();
      const rows = yield* jira
        .list({
          projectId: input.projectId,
          state: input.state,
          ...(query ? { query } : {}),
          limit,
        })
        .pipe(Effect.result);
      if (rows._tag === "Failure") {
        return {
          source: {
            tracker: "jira" as const,
            label,
            status: "error" as const,
            detail: rows.failure.detail,
          },
          issues: [],
        };
      }
      return {
        source: { tracker: "jira" as const, label, status: "ready" as const },
        issues: rows.success.map(mapWorkItemSummary),
      };
    });

  const readLinear = (input: IssuesListInput, limit: number): Effect.Effect<SourceRead | null> =>
    Effect.gen(function* () {
      if (input.trackers && !input.trackers.includes("linear")) return null;
      if (!(yield* linear.isConfigured)) {
        return input.trackers?.includes("linear")
          ? unconfigured("linear", "Linear", "Add a Linear API key in Settings → Source control.")
          : null;
      }
      const workspace = yield* linear.workspaceLabel;
      const label = workspace ? `Linear · ${workspace}` : "Linear";
      const query = input.query?.trim();
      const rows = yield* linear
        .listIssues({ state: input.state, ...(query ? { query } : {}), limit })
        .pipe(Effect.result);
      // The workspace name is learned on the first read; label with it once known.
      const labelAfter = (yield* linear.workspaceLabel) ?? workspace;
      const finalLabel = labelAfter ? `Linear · ${labelAfter}` : label;
      if (rows._tag === "Failure") {
        return {
          source: {
            tracker: "linear" as const,
            label: finalLabel,
            status: "error" as const,
            detail: rows.failure.detail,
          },
          issues: [],
        };
      }
      return {
        source: { tracker: "linear" as const, label: finalLabel, status: "ready" as const },
        issues: rows.success,
      };
    });

  const list: IssueTrackerServiceShape["list"] = (input) =>
    Effect.gen(function* () {
      const project = yield* loadProject("issues.list", input.projectId);
      const limit = sanitizeIssueListLimit(input.limit);
      const reads = yield* Effect.all(
        [readRepository(project, input, limit), readJira(input, limit), readLinear(input, limit)],
        { concurrency: "unbounded" },
      );
      const present = reads.filter((read): read is SourceRead => read !== null);
      return {
        issues: mergeIssueLists(present.map((read) => read.issues)),
        sources: present.map((read) => read.source),
      };
    }).pipe(Effect.withSpan("IssueTrackerService.list"));

  const requireRepository = (
    operation: string,
    project: OrchestrationProjectShell,
    tracker: RepositoryIssueTrackerKind,
  ): Effect.Effect<SourceControlProviderHandle, IssueTrackerError> =>
    resolveRepository(project).pipe(
      Effect.flatMap((repository) =>
        repository && repository.tracker === tracker
          ? Effect.succeed(repository.handle)
          : Effect.fail(
              trackerError(operation, `This project's repository is not on ${tracker}.`, {
                tracker,
              }),
            ),
      ),
    );

  const requireIssueNumber = (operation: string, tracker: IssueTrackerKind, key: string) => {
    const number = parseRepositoryIssueNumber(key);
    return number === null
      ? Effect.fail(trackerError(operation, `${key} is not an issue number.`, { tracker }))
      : Effect.succeed(number);
  };

  const get: IssueTrackerServiceShape["get"] = (input) =>
    Effect.gen(function* () {
      const { tracker, key } = input.ref;
      const operation = "issues.get";
      if (tracker === "linear") return yield* linear.getIssue(key);
      if (tracker === "jira") {
        return yield* jira.get({ projectId: input.projectId, key }).pipe(
          Effect.map(mapWorkItemDetail),
          Effect.mapError((cause) =>
            trackerError(operation, cause.detail, { tracker: "jira", cause }),
          ),
        );
      }
      if (!isRepositoryTracker(tracker)) {
        return yield* trackerError(operation, `Unknown issue tracker ${tracker}.`);
      }
      const project = yield* loadProject(operation, input.projectId);
      const handle = yield* requireRepository(operation, project, tracker);
      const number = yield* requireIssueNumber(operation, tracker, key);
      const detail = yield* handle.provider
        .getIssue({
          cwd: project.workspaceRoot,
          ...(handle.context ? { context: handle.context } : {}),
          reference: String(number),
        })
        .pipe(
          Effect.mapError((cause) => trackerError(operation, cause.detail, { tracker, cause })),
        );
      return mapRepositoryIssueDetail(tracker, detail, repositoryLabel(project));
    }).pipe(Effect.withSpan("IssueTrackerService.get"));

  const addComment: IssueTrackerServiceShape["addComment"] = (input) =>
    Effect.gen(function* () {
      const { tracker, key } = input.ref;
      const operation = "issues.addComment";
      if (tracker === "linear") return yield* linear.addComment({ key, body: input.body });
      if (tracker === "jira") {
        return yield* jira.addComment({ projectId: input.projectId, key, body: input.body }).pipe(
          Effect.map(mapWorkItemDetail),
          Effect.mapError((cause) =>
            trackerError(operation, cause.detail, { tracker: "jira", cause }),
          ),
        );
      }
      if (!isRepositoryTracker(tracker)) {
        return yield* trackerError(operation, `Unknown issue tracker ${tracker}.`);
      }
      const project = yield* loadProject(operation, input.projectId);
      const handle = yield* requireRepository(operation, project, tracker);
      const number = yield* requireIssueNumber(operation, tracker, key);
      const detail = yield* handle.provider
        .addIssueComment({
          cwd: project.workspaceRoot,
          ...(handle.context ? { context: handle.context } : {}),
          reference: String(number),
          body: input.body,
        })
        .pipe(
          Effect.mapError((cause) => trackerError(operation, cause.detail, { tracker, cause })),
        );
      return mapRepositoryIssueDetail(tracker, detail, repositoryLabel(project));
    }).pipe(Effect.withSpan("IssueTrackerService.addComment"));

  return IssueTrackerService.of({ list, get, addComment });
});

export const layer = Layer.effect(IssueTrackerService, make());
