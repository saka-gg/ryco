import { EnvironmentId, ProjectId } from "@ryco/contracts/base-schemas";
import { describe, expect, it, vi } from "vite-plus/test";

import { pullRequestSearchGroup } from "./pullRequestSearchSource.ts";

const ROUTE = {
  name: "ProjectPullRequest",
  params: {
    environmentId: EnvironmentId.make("env-a"),
    projectId: ProjectId.make("app"),
    number: "12",
  },
} as const;

describe("pullRequestSearchGroup", () => {
  it("carries a saved time and an unavailable source even with no matches", () => {
    expect(
      pullRequestSearchGroup({
        results: [],
        loading: false,
        unavailable: "Mac is offline.",
        savedAt: 50,
      }).notice,
    ).toEqual({ message: "Mac is offline.", savedAt: 50 });
  });
  it("keeps refresh recovery available with earlier PR matches", () => {
    const refresh = vi.fn();
    const group = pullRequestSearchGroup({
      results: [
        {
          key: "a",
          number: 12,
          title: "Fix login",
          subtitle: "acme/app",
          route: ROUTE,
        },
      ],
      loading: false,
      unavailable: "Couldn’t refresh every list.",
      refresh,
    });
    expect(group.results).toHaveLength(1);
    expect(group.notice?.message).toContain("Couldn’t refresh");
    group.notice?.retry?.();
    expect(refresh).toHaveBeenCalledOnce();
  });
  it("turns the PRs feature's answer into Search's PRs group, leading to each", () => {
    const group = pullRequestSearchGroup({
      results: [
        { key: "a", number: 12, title: "Fix login", subtitle: "acme/app · open", route: ROUTE },
      ],
      loading: true,
      unavailable: null,
    });
    expect(group).toMatchObject({ scope: "pullRequests", loading: true });
    expect(group.results[0]).toMatchObject({
      title: "Fix login",
      detail: "acme/app · open",
      trailing: "#12",
    });
    expect(group.results[0]?.route).toEqual(ROUTE);
  });
});
