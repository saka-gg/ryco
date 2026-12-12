import {
  AtlassianConnectionId,
  IssueTrackerError,
  ProjectId,
  SourceControlProviderError,
  WorkItemProviderError,
  type IssueSummary,
  type OrchestrationProjectShell,
  type SourceControlIssueSummary,
  type WorkItemSummary,
} from "@ryco/contracts";
import { assert, it, vi } from "@effect/vitest";
import { DateTime, Effect, Layer, Option } from "effect";

import { JiraWorkItemService } from "../atlassian/JiraWorkItemService.ts";
import { LinearService } from "../linear/LinearService.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import {
  ProjectAtlassianLinkRepository,
  type ProjectAtlassianLinkRecord,
} from "../persistence/Services/ProjectAtlassianLinks.ts";
import type { SourceControlProviderShape } from "../sourceControl/SourceControlProvider.ts";
import { SourceControlProviderRegistry } from "../sourceControl/SourceControlProviderRegistry.ts";
import { IssueTrackerService, layer as IssueTrackerServiceLive } from "./IssueTrackerService.ts";

const projectId = ProjectId.make("project-1");
const at = (iso: string) => Option.some(DateTime.makeUnsafe(iso));

const project: OrchestrationProjectShell = {
  id: projectId,
  kind: "project",
  title: "Engine",
  workspaceRoot: "/repo/engine",
  projectMetadataDir: ".ryco",
  repositoryIdentity: {
    canonicalKey: "github.com/acme/engine",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "git@github.com:acme/engine",
    },
    owner: "acme",
    name: "engine",
    remotes: [],
  },
  defaultModelSelection: null,
  customAvatarContentHash: null,
  preferredRemoteName: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const githubIssue = (number: number, state: "open" | "closed", updated: string) =>
  ({
    provider: "github",
    number,
    title: `GitHub issue ${number}`,
    url: `https://github.com/acme/engine/issues/${number}`,
    state,
    author: "octocat",
    updatedAt: at(updated),
    labels: [{ name: "bug", color: "d73a4a" }],
    assignees: ["hubot"],
    commentsCount: 2,
  }) satisfies SourceControlIssueSummary;

const jiraItem: WorkItemSummary = {
  provider: "jira",
  key: "KAN-7",
  title: "Jira work",
  url: "https://acme.atlassian.net/browse/KAN-7",
  state: "in_progress",
  stateName: "In Progress",
  assignee: "Grace",
  reporter: "Alan",
  labels: ["backend"],
  updatedAt: at("2026-12-03T00:00:00.000Z"),
};

const linearIssue: IssueSummary = {
  tracker: "linear",
  key: "ENG-1",
  displayKey: "ENG-1",
  title: "Linear work",
  url: "https://linear.app/acme/issue/ENG-1",
  state: "open",
  scope: "ENG",
  assignees: [],
  labels: [],
  updatedAt: at("2026-12-02T00:00:00.000Z"),
};

function jiraLink(keys: ReadonlyArray<string>): ProjectAtlassianLinkRecord {
  const timestamp = "2026-06-08T00:00:00.000Z";
  return {
    projectId,
    jiraConnectionId: AtlassianConnectionId.make("atl-1"),
    bitbucketConnectionId: null,
    jiraCloudId: null,
    jiraSiteUrl: "https://acme.atlassian.net",
    jiraProjectKeys: [...keys],
    bitbucketWorkspace: null,
    bitbucketRepoSlug: null,
    defaultIssueTypeName: null,
    branchNameTemplate: "{issueKey}-{titleSlug}",
    commitMessageTemplate: "{issueKey}: {summary}",
    pullRequestTitleTemplate: "{issueKey}: {summary}",
    smartLinkingEnabled: true,
    autoAttachWorkItems: true,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function makeProvider(overrides: Partial<SourceControlProviderShape>): SourceControlProviderShape {
  const notUsed = () => Effect.die("not used in this test");
  return {
    kind: "github",
    listChangeRequests: notUsed,
    getChangeRequest: notUsed,
    createChangeRequest: notUsed,
    getRepositoryCloneUrls: notUsed,
    createRepository: notUsed,
    getDefaultBranch: notUsed,
    checkoutChangeRequest: notUsed,
    listIssues: notUsed,
    getIssue: notUsed,
    addIssueComment: notUsed,
    addIssueCommentReaction: notUsed,
    searchIssues: notUsed,
    searchChangeRequests: notUsed,
    getChangeRequestDetail: notUsed,
    addChangeRequestComment: notUsed,
    addChangeRequestCommentReaction: notUsed,
    getChangeRequestDiff: notUsed,
    createIssue: notUsed,
    listLabels: notUsed,
    listAssignees: notUsed,
    getPullRequestState: notUsed,
    getIssueState: notUsed,
    ...overrides,
  };
}

function makeLayer(input: {
  readonly repository?: Partial<SourceControlProviderShape> | null;
  readonly jiraLink?: ProjectAtlassianLinkRecord | null;
  readonly jiraList?: () => Effect.Effect<ReadonlyArray<WorkItemSummary>, WorkItemProviderError>;
  readonly linearConfigured?: boolean;
  readonly linearList?: () => Effect.Effect<ReadonlyArray<IssueSummary>, IssueTrackerError>;
}) {
  const provider = makeProvider(input.repository ?? {});
  const jiraList = vi.fn(input.jiraList ?? (() => Effect.succeed([jiraItem])));
  const linearList = vi.fn(input.linearList ?? (() => Effect.succeed([linearIssue])));
  const resolveRepository = vi.fn();
  const layer = IssueTrackerServiceLive.pipe(
    Layer.provide(
      Layer.mock(ProjectionSnapshotQuery)({
        getProjectShellById: (id) =>
          Effect.succeed(id === projectId ? Option.some(project) : Option.none()),
      }),
    ),
    Layer.provide(
      Layer.mock(SourceControlProviderRegistry)({
        detectProviderFromRemoteUrl: () => null,
        resolveHandle: () => {
          resolveRepository();
          return input.repository === null
            ? Effect.fail(
                new SourceControlProviderError({
                  provider: "unknown",
                  operation: "resolve",
                  detail: "no remote",
                }),
              )
            : Effect.succeed({ provider, context: null });
        },
      }),
    ),
    Layer.provide(
      Layer.mock(ProjectAtlassianLinkRepository)({
        getByProjectId: () => Effect.succeed(Option.fromNullishOr(input.jiraLink ?? null)),
      }),
    ),
    Layer.provide(
      Layer.mock(JiraWorkItemService)({
        list: () => jiraList(),
        get: () => Effect.die("unexpected Jira get"),
      }),
    ),
    Layer.provide(
      Layer.mock(LinearService)({
        isConfigured: Effect.succeed(input.linearConfigured ?? true),
        workspaceLabel: Effect.succeed("Acme"),
        listIssues: () => linearList(),
        getIssue: () => Effect.die("unexpected Linear get"),
      }),
    ),
  );
  return { layer, jiraList, linearList, resolveRepository };
}

it.effect("merges every tracker's rows newest first and labels each source", () => {
  const listIssues = vi.fn(() =>
    Effect.succeed([
      githubIssue(1, "open", "2026-12-01T00:00:00.000Z"),
      githubIssue(2, "open", "2026-12-04T00:00:00.000Z"),
    ]),
  );
  const { layer } = makeLayer({
    repository: { listIssues },
    jiraLink: jiraLink(["KAN"]),
  });
  return Effect.gen(function* () {
    const issues = yield* IssueTrackerService;
    const result = yield* issues.list({ projectId, state: "open" });
    assert.deepStrictEqual(
      result.issues.map((issue) => `${issue.tracker}:${issue.displayKey}`),
      ["github:#2", "jira:KAN-7", "linear:ENG-1", "github:#1"],
    );
    assert.deepStrictEqual(result.sources, [
      { tracker: "github", label: "acme/engine", status: "ready" },
      { tracker: "jira", label: "Jira · KAN", status: "ready" },
      { tracker: "linear", label: "Linear · Acme", status: "ready" },
    ]);
    const github = result.issues.find((issue) => issue.tracker === "github");
    assert.deepStrictEqual(
      { ...github, updatedAt: undefined },
      {
        tracker: "github",
        key: "2",
        displayKey: "#2",
        title: "GitHub issue 2",
        url: "https://github.com/acme/engine/issues/2",
        state: "open",
        scope: "acme/engine",
        author: "octocat",
        assignees: ["hubot"],
        labels: [{ name: "bug", color: "d73a4a" }],
        commentsCount: 2,
        updatedAt: undefined,
      },
    );
    const jira = result.issues.find((issue) => issue.tracker === "jira");
    assert.strictEqual(jira?.scope, "KAN");
    assert.deepStrictEqual(jira?.assignees, ["Grace"]);
    assert.deepStrictEqual(listIssues.mock.calls, [
      [{ cwd: "/repo/engine", state: "open", limit: 50 }],
    ] as unknown);
  }).pipe(Effect.provide(layer));
});

it.effect("keeps the other trackers' rows when one fails", () => {
  const { layer } = makeLayer({
    repository: {
      listIssues: () =>
        Effect.fail(
          new SourceControlProviderError({
            provider: "github",
            operation: "listIssues",
            detail: "gh is not signed in",
          }),
        ),
    },
    linearList: () =>
      Effect.fail(
        new IssueTrackerError({ tracker: "linear", operation: "x", detail: "rate limited" }),
      ),
  });
  return Effect.gen(function* () {
    const issues = yield* IssueTrackerService;
    const result = yield* issues.list({ projectId, state: "all" });
    assert.deepStrictEqual(result.issues, []);
    assert.deepStrictEqual(result.sources, [
      { tracker: "github", label: "acme/engine", status: "error", detail: "gh is not signed in" },
      { tracker: "linear", label: "Linear · Acme", status: "error", detail: "rate limited" },
    ]);
  }).pipe(Effect.provide(layer));
});

it.effect("reads only the asked-for trackers and reports one that is not set up", () => {
  const listIssues = vi.fn(() => Effect.succeed([]));
  const { layer, linearList, resolveRepository } = makeLayer({
    repository: { listIssues },
    linearConfigured: false,
  });
  return Effect.gen(function* () {
    const issues = yield* IssueTrackerService;
    const result = yield* issues.list({ projectId, state: "open", trackers: ["jira", "linear"] });
    assert.deepStrictEqual(
      result.sources.map((source) => [source.tracker, source.status]),
      [
        ["jira", "unconfigured"],
        ["linear", "unconfigured"],
      ],
    );
    const implicit = yield* issues.list({
      projectId,
      state: "open",
      trackers: ["jira", "linear"],
      configuredOnly: true,
    });
    assert.deepStrictEqual(implicit, { issues: [], sources: [] });
    assert.strictEqual(resolveRepository.mock.calls.length, 0);
    assert.strictEqual(listIssues.mock.calls.length, 0);
    assert.strictEqual(linearList.mock.calls.length, 0);
  }).pipe(Effect.provide(layer));
});

it.effect("searches a repository and keeps only rows in the asked-for state", () => {
  const searchIssues = vi.fn(() =>
    Effect.succeed([
      githubIssue(3, "open", "2026-12-01T00:00:00.000Z"),
      githubIssue(4, "closed", "2026-12-02T00:00:00.000Z"),
    ]),
  );
  const { layer } = makeLayer({ repository: { searchIssues }, linearConfigured: false });
  return Effect.gen(function* () {
    const issues = yield* IssueTrackerService;
    const result = yield* issues.list({ projectId, state: "closed", query: " carry ", limit: 10 });
    assert.deepStrictEqual(
      result.issues.map((issue) => issue.key),
      ["4"],
    );
    assert.deepStrictEqual(searchIssues.mock.calls, [
      [{ cwd: "/repo/engine", query: "carry", state: "closed", limit: 10 }],
    ] as unknown);
  }).pipe(Effect.provide(layer));
});

it.effect("has no repository rows for in-progress, which repository issues don't have", () => {
  const listIssues = vi.fn(() => Effect.succeed([]));
  const { layer } = makeLayer({ repository: { listIssues }, linearConfigured: false });
  return Effect.gen(function* () {
    const issues = yield* IssueTrackerService;
    const result = yield* issues.list({ projectId, state: "in_progress" });
    assert.strictEqual(listIssues.mock.calls.length, 0);
    assert.deepStrictEqual(result.sources, [
      { tracker: "github", label: "acme/engine", status: "ready" },
    ]);
  }).pipe(Effect.provide(layer));
});

it.effect("reads a repository issue's detail by number", () => {
  const getIssue = vi.fn(() =>
    Effect.succeed({
      ...githubIssue(9, "open", "2026-12-01T00:00:00.000Z"),
      body: "Body",
      comments: [
        {
          id: "c1",
          author: "hubot",
          body: "Looking",
          createdAt: DateTime.makeUnsafe("2026-12-01T01:00:00.000Z"),
          authorAssociation: "MEMBER",
        },
      ],
      truncated: false,
    }),
  );
  const { layer } = makeLayer({ repository: { getIssue } });
  return Effect.gen(function* () {
    const issues = yield* IssueTrackerService;
    const detail = yield* issues.get({ projectId, ref: { tracker: "github", key: "#9" } });
    assert.strictEqual(detail.displayKey, "#9");
    assert.strictEqual(detail.body, "Body");
    assert.deepStrictEqual(
      detail.comments.map((comment) => Object.keys(comment).toSorted()),
      [["author", "body", "createdAt", "id"]],
    );
    assert.deepStrictEqual(getIssue.mock.calls, [
      [{ cwd: "/repo/engine", reference: "9" }],
    ] as unknown);

    const wrongHost = yield* issues
      .get({ projectId, ref: { tracker: "gitlab", key: "9" } })
      .pipe(Effect.flip);
    assert.include(wrongHost.detail, "not on gitlab");
    const notANumber = yield* issues
      .get({ projectId, ref: { tracker: "github", key: "ENG-1" } })
      .pipe(Effect.flip);
    assert.include(notANumber.detail, "not an issue number");
  }).pipe(Effect.provide(layer));
});
