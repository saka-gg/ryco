import { describe, expect, it, vi } from "vite-plus/test";

import { pullRequestSearchGroup } from "./pullRequestSearchSource";

describe("pullRequestSearchGroup", () => {
  it("carries a saved time and an unavailable source even with no matches", () => {
    expect(
      pullRequestSearchGroup(
        { results: [], loading: false, unavailable: "Mac is offline.", savedAt: 50 },
        vi.fn(),
      ).notice,
    ).toEqual({ message: "Mac is offline.", savedAt: 50 });
  });
  it("keeps refresh recovery available with earlier PR matches", () => {
    const refresh = vi.fn();
    const group = pullRequestSearchGroup(
      {
        results: [
          {
            key: "a",
            number: 12,
            title: "Fix login",
            subtitle: "acme/app",
            route: { name: "PR", params: {} },
          },
        ],
        loading: false,
        unavailable: "Couldn’t refresh every list.",
        refresh,
      },
      vi.fn(),
    );
    expect(group.results).toHaveLength(1);
    expect(group.notice?.message).toContain("Couldn’t refresh");
    group.notice?.retry?.();
    expect(refresh).toHaveBeenCalledOnce();
  });
  it("turns the PRs feature's answer into Search's PRs group, opening each route", () => {
    const route = { name: "ProjectPullRequest", params: { number: "12" } };
    const open = vi.fn();
    const group = pullRequestSearchGroup(
      {
        results: [{ key: "a", number: 12, title: "Fix login", subtitle: "acme/app · open", route }],
        loading: true,
        unavailable: null,
      },
      open,
    );
    expect(group).toMatchObject({ scope: "pullRequests", loading: true });
    expect(group.results[0]).toMatchObject({
      title: "Fix login",
      detail: "acme/app · open",
      trailing: "#12",
    });
    group.results[0]?.open();
    expect(open).toHaveBeenCalledWith(route);
  });
});
