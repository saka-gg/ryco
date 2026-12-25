import type {
  EnvironmentId,
  ProjectId,
  SourceControlInvolvedChangeRequestsResult,
  SourceControlInvolvedChangeRequestsSource,
  ChangeRequestInvolvement,
} from "@ryco/contracts";
import * as Option from "effect/Option";
import { describe, expect, it } from "vitest";
import type { InboxEnvironment } from "@ryco/mobile-core/features/chats/model/inboxModel";
import type { PullRequestRepositoryProject } from "@ryco/mobile-core/features/pullRequests/model/pullRequestRepositoriesModel";
import {
  indexCrossRepositorySearch,
  searchCrossRepositoryIndex,
  planPullRequestSearch,
  type CrossRepositorySearchRead,
} from "./crossRepositorySearchModel";

function deriveCrossRepositorySearch(
  query: string,
  ...input: Parameters<typeof indexCrossRepositorySearch>
) {
  return searchCrossRepositoryIndex(query, indexCrossRepositorySearch(...input));
}

const FIRST = "env-a" as EnvironmentId;
const SECOND = "env-b" as EnvironmentId;
const capable = new Set([FIRST, SECOND]);
function checkout(
  environmentId: EnvironmentId,
  name: string,
  repo = "github.com/acme/app",
): PullRequestRepositoryProject {
  const cwd = `/${name}`;
  return {
    environmentId,
    cwd,
    id: name as ProjectId,
    name,
    repositoryIdentity: {
      locator: { source: "git-remote", remoteName: "origin", remoteUrl: `https://${repo}.git` },
      canonicalKey: repo,
      provider: "github",
      remotes: [],
      rootPath: name === "worktree" ? "/root" : cwd,
    },
  };
}
function machine(
  environmentId: EnvironmentId,
  extra: Partial<InboxEnvironment> = {},
): InboxEnvironment {
  return {
    environmentId,
    label: environmentId === FIRST ? "Mac" : "Studio",
    role: "owner",
    connectionState: "connected",
    shellCurrent: true,
    ...extra,
  };
}
function entry(
  repositoryKey: string,
  number: number,
  involvement: ChangeRequestInvolvement = "authored",
) {
  return {
    repositoryKey,
    repositoryLabel: repositoryKey.slice(repositoryKey.indexOf("/") + 1),
    involvements: [involvement],
    changeRequest: {
      provider: "github",
      title: `Improve search ${number}`,
      number,
      url: `https://${repositoryKey}/pull/${number}`,
      headRefName: "better-search",
      baseRefName: "main",
      state: "open",
      updatedAt: Option.none(),
    },
  } as const;
}

function read(
  entries: SourceControlInvolvedChangeRequestsResult["entries"],
  source: Partial<SourceControlInvolvedChangeRequestsSource> = {},
): CrossRepositorySearchRead {
  return {
    data: {
      oldestReadAt: 100,
      retained: false,
      entries,
      sources: [
        {
          provider: "github",
          name: "github.com",
          scope: "host",
          status: "ok",
          truncated: false,
          viewerLogin: "alice",
          ...source,
        },
      ],
      skippedCwds: [],
      truncated: false,
    },
    fetching: false,
    failed: false,
    exhausted: false,
  };
}
const projects = [checkout(FIRST, "worktree"), checkout(FIRST, "root"), checkout(SECOND, "second")];
const machines = [machine(FIRST), machine(SECOND)];
const plan = planPullRequestSearch(projects, machines, capable);
const row = entry("github.com/acme/app", 12);

describe("opt-in search across machines", () => {
  it("uses only connected capable operators with current shells, never wakes another machine", () => {
    for (const overrides of [
      { connectionState: "offline" },
      { connectionState: "reconnecting" },
      { connectionState: "read-only" },
      { shellCurrent: false },
      { stale: true },
      { role: "viewer" },
      { role: "client" },
    ] as const) {
      const partial = planPullRequestSearch(
        projects,
        [machine(FIRST, { role: "operator" }), machine(SECOND, overrides)],
        capable,
      );
      expect(
        partial.targets.map((target) => [target.environmentId, target.sources, target.cwds]),
      ).toEqual([[FIRST, "hosts", ["/root", "/worktree"]]]);
      expect(partial.excluded).toEqual(["Studio"]);
    }
    const unsupported = planPullRequestSearch(projects, machines, new Set());
    expect(unsupported.targets).toEqual([]);
    expect(deriveCrossRepositorySearch("#12", unsupported, [])).toMatchObject({
      loading: false,
      partial: true,
      results: [],
      unavailable: expect.stringContaining("No connected machine"),
    });
  });
  it("presents settled machines immediately and keeps failures, limits, rate limiting, and retry exhaustion visible", () => {
    const available = read([row]);
    const waiting = deriveCrossRepositorySearch("search", plan, [available, undefined]);
    expect(waiting.loading).toBe(true);
    expect(waiting.results[0]?.route.params).toEqual({
      environmentId: FIRST,
      projectId: "root",
      number: "12",
    });
    const failed = deriveCrossRepositorySearch("search", plan, [
      { ...available, failed: true },
      read([], { status: "paused", truncated: true }),
    ]);
    expect(failed.results).toHaveLength(1);
    expect(failed.loading).toBe(false);
    expect(failed.partial).toBe(true);
    expect(failed.notices.join(" ")).toMatch(/failed.*paused.*truncated/);
    expect(failed.notices.join(" ")).toContain(new Date(100).toLocaleString());
    const unfinished = read([], { status: "loading" });
    expect(deriveCrossRepositorySearch("search", plan, [available, unfinished]).loading).toBe(true);
    expect(
      deriveCrossRepositorySearch("search", plan, [available, { ...unfinished, exhausted: true }]),
    ).toMatchObject({ loading: false, partial: true });
  });
  it("merges a known login, leaves different accounts distinct, and routes through a reporting checkout only", () => {
    const index = indexCrossRepositorySearch(plan, [
      read([row]),
      read([row], { viewerLogin: "bob" }),
    ]);
    expect(
      searchCrossRepositoryIndex("acme/app @alice", index).results.map(
        (result) => result.route.params.environmentId,
      ),
    ).toEqual([FIRST]);
    expect(
      searchCrossRepositoryIndex("acme/app @bob", index).results.map(
        (result) => result.route.params.environmentId,
      ),
    ).toEqual([SECOND]);
    const same = deriveCrossRepositorySearch("#12", plan, [
      read([row]),
      read([row], { viewerLogin: "ALICE" }),
    ]);
    expect(same.partial).toBe(false);
    expect(same.results).toHaveLength(1);
    const distinct = deriveCrossRepositorySearch("better-search", plan, [
      read([row]),
      read([row], { viewerLogin: "bob" }),
    ]);
    expect(distinct.results.map((item) => item.subtitle)).toEqual([
      "acme/app · @alice · Mac · open",
      "acme/app · @bob · Studio · open",
    ]);
    expect(distinct.results.map((item) => item.route.params.environmentId)).toEqual([
      FIRST,
      SECOND,
    ]);
    const elsewhere = entry("github.com/acme/other", 12);
    const restricted = planPullRequestSearch(
      [...projects, checkout(SECOND, "other", elsewhere.repositoryKey)],
      machines,
      capable,
    );
    const hidden = deriveCrossRepositorySearch("#12", restricted, [
      read([elsewhere]),
      read([], { viewerLogin: "bob" }),
    ]);
    expect(hidden.results).toEqual([]);
    expect(hidden.notices[0]).toContain("no checkout");
  });
  it("matches the pasted URL's repository and respects aliases only on their own machine", () => {
    const alias = planPullRequestSearch(
      [
        checkout(FIRST, "app", "github.com-work/acme/app"),
        checkout(FIRST, "other", "github.com/acme/other"),
        checkout(SECOND, "app", "github.com-work/acme/app"),
      ],
      machines,
      capable,
    );
    const answer = deriveCrossRepositorySearch("https://github.com/acme/app/pull/12/files", alias, [
      read([row, entry("github.com/acme/other", 12)], { checkoutHost: "github.com-work" }),
      read([row], { viewerLogin: "bob" }),
    ]);
    expect(answer.results.map((item) => item.route.params)).toEqual([
      { number: "12", projectId: "app", environmentId: FIRST },
    ]);
    expect(answer.notices[0]).toContain("no checkout");
  });
  it("reports local result limits and excludes unregistered machines and chat projects", () => {
    const local = planPullRequestSearch(
      [...projects, { ...checkout(FIRST, "chat"), kind: "chat" }],
      [machine(FIRST)],
      capable,
    );
    expect(local.targets[0]?.cwds).toEqual(["/root", "/worktree"]);
    expect(local.excluded).toEqual([]);
    const answer = deriveCrossRepositorySearch("improve", local, [
      read(Array.from({ length: 25 }, (_, i) => entry(row.repositoryKey, i + 1))),
    ]);
    expect(answer.results).toHaveLength(20);
    expect(answer.notices[0]).toContain("first 20");
  });
});
