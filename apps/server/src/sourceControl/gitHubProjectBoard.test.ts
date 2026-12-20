import { Effect } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { describe, expect, it } from "vitest";
import { GitHubProjectBoardSnapshot, WS_METHODS } from "@ryco/contracts";
import { Schema } from "effect";
import { rpcAccessFor, rpcDeliveryEffectFor } from "@ryco/shared/rpcAccessPolicy";
import type { VcsProcessRunInput } from "../vcs/VcsProcess.ts";
import { parseGitHubProjectView } from "@ryco/shared/gitHubProjectView";
import { readGitHubProjectBoard } from "./gitHubProjectBoard.ts";

const viewUrl = "https://github.com/orgs/example/projects/2/views/1";
const stamp = { id: "view-a", filter: "is:open label:ship", updatedAt: "2026-01-03T11:00:00Z" };
const viewer = { id: "viewer-a", login: "sam" };
const asField = (name: string, names: string[]) => ({
  name,
  dataType: "SINGLE_SELECT",
  options: names.map((value) => ({ name: value })),
});
const status = asField("Stage", ["Queue", "Review", "Done"]);
const priority = asField("Impact", ["Urgent", "Low", "High"]);
const pageInfo = (cursor: string | null) => ({ hasNextPage: cursor !== null, endCursor: cursor });
const meta = {
  data: {
    viewer,
    owner: {
      projectV2: {
        id: "P",
        title: "Board",
        fields: {
          pageInfo: pageInfo(null),
          nodes: [
            status,
            priority,
            { name: "Target", dataType: "DATE" },
            { name: "Start", dataType: "DATE" },
          ],
        },
        view: {
          ...stamp,
          name: "My view",
          layout: "BOARD_LAYOUT",
          verticalGroupByFields: { nodes: [status] },
        },
      },
    },
  },
};
const rows = Array.from({ length: 45 }, (_, n) => ({
  id: `row-${n}`,
  isArchived: false,
  content: {
    __typename: n === 44 ? "PullRequest" : "Issue",
    number: n === 44 ? 7 : n + 1,
    title: `Card ${n}`,
    repository: { nameWithOwner: n === 44 ? "other/repo" : "example/repo" },
    labels: { nodes: [{ name: "ship" }] },
    assignees: { nodes: [{ login: "sam" }] },
    linked: { nodes: n === 6 ? [{ number: 2, repository: { nameWithOwner: "other/prs" } }] : [] },
  },
  status: n === 44 ? null : { name: "Review" },
  priority: n === 1 ? null : { name: "High" },
  due: n === 0 ? { date: "2026-03-29" } : null,
}));
const page = (items: readonly unknown[], cursor: string | null) => ({
  data: {
    viewer,
    node: {
      id: "P",
      view: stamp,
      items: { nodes: items, pageInfo: pageInfo(cursor) },
    },
  },
});
function gh(...responses: unknown[]) {
  const credentials = { current: "synthetic-A", after: "synthetic-A" };
  let tokenReads = 0;
  const calls: VcsProcessRunInput[] = [];
  return {
    credentials,
    calls,
    run: (call: VcsProcessRunInput) =>
      Effect.sync(() => {
        if (call.args[0] === "auth") {
          return {
            exitCode: ChildProcessSpawner.ExitCode(0),
            stdout: tokenReads++ === 0 ? credentials.current : credentials.after,
            stderr: "",
            stdoutTruncated: false,
            stderrTruncated: false,
          };
        }
        expect(call.env?.GH_TOKEN).toBe(credentials.current);
        calls.push(call);
        const response = responses[calls.length - 1];
        if (!response) throw new Error("Unexpected request");
        return {
          exitCode: ChildProcessSpawner.ExitCode(0),
          stdout: JSON.stringify(response),
          stderr: "",
          stdoutTruncated: false,
          stderrTruncated: false,
        };
      }),
  };
}
describe("GitHub Projects saved board read", () => {
  it("accepts nullable single-select names", async () => {
    const result = await Effect.runPromise(
      readGitHubProjectBoard(
        gh(meta, page([{ ...rows[0], status: { name: null }, priority: { name: null } }], null)),
        { viewUrl, priorityField: "Impact" },
      ),
    );
    expect(result.cards[0]).toMatchObject({ status: null, priority: null });
  });
  it("only accepts explicit github.com saved views", () => {
    expect(parseGitHubProjectView(viewUrl)?.ownerType).toBe("organization");
    expect(
      parseGitHubProjectView("https://github.com/users/sam/projects/1/views/2/")?.ownerType,
    ).toBe("user");
    for (const bad of [
      viewUrl + "?ref=x",
      viewUrl.replace("github.com", "github.com.evil.example"),
      "https://owner:pass@github.com/orgs/test/projects/1/views/1",
      viewUrl.replace("views/1", "views/-1"),
    ])
      expect(parseGitHubProjectView(bad)).toBeNull();
  });
  it("enforces owner/read at the node policy, not write or operator", () => {
    expect(rpcAccessFor(WS_METHODS.sourceControlGetGitHubProjectBoard)).toBe("owner");
    expect(rpcDeliveryEffectFor(WS_METHODS.sourceControlGetGitHubProjectBoard)).toBe("read");
  });
  it("reads a two-page saved filter, original field options, linked PRs and date-only due dates without duplicating cards", async () => {
    const runner = gh(
      meta,
      page(
        [...rows.slice(0, 39), { ...rows[1], id: "draft", content: { __typename: "DraftIssue" } }],
        "after1",
      ),
      page(
        [
          rows[38],
          ...rows.slice(39),
          { ...rows[1], id: "archived", isArchived: true },
          { ...rows[0], id: "redacted", content: null },
        ],
        null,
      ),
    );
    const result = await Effect.runPromise(
      readGitHubProjectBoard(runner, { viewUrl, priorityField: "Impact", dateField: "Target" }),
    );
    expect(Schema.is(GitHubProjectBoardSnapshot)(result)).toBe(true);
    expect(result.cards).toHaveLength(45);
    expect(result.columns).toEqual(["Queue", "Review", "Done"]);
    expect(result.priorities).toEqual(["Urgent", "Low", "High"]);
    expect(result.dateFields).toEqual(["Target", "Start"]);
    expect(result.cards[0]?.dueDate).toBe("2026-03-29");
    expect(result.cards[1]?.priority).toBe(null);
    expect(result.cards[6]?.linkedPullRequests).toEqual([
      { number: 2, url: "https://github.com/other/prs/pull/2" },
    ]);
    expect(result.cards[7]?.linkedPullRequests).toEqual([]);
    expect(result.cards[44]?.status).toBe(null);
    expect(result.cards.filter((c) => c.number === 7).map((c) => c.url)).toEqual([
      "https://github.com/example/repo/issues/7",
      "https://github.com/other/repo/pull/7",
    ]);
    for (const [index, call] of runner.calls.entries()) {
      expect(call.command).toBe("gh");
      expect(call.args).toEqual(["api", "--hostname", "github.com", "graphql", "--input", "-"]);
      expect(call.stdin).not.toContain("mutation ");
      if (index > 0) {
        expect(JSON.parse(call.stdin ?? "").variables).toMatchObject({
          filter: stamp.filter,
          status: "Stage",
          priority: "Impact",
          date: "Target",
          cursor: index === 1 ? null : "after1",
        });
      }
    }
  });
  it("refuses a response over the relay byte budget rather than silently returning a partial board", async () => {
    const makeRows = (start: number) =>
      rows.slice(0, 40).map((row, i) => ({
        ...row,
        id: String(start + i),
        content: { ...row.content, title: "ä".repeat(15000) },
      }));
    const runner = gh(
      meta,
      page(makeRows(0), "1"),
      page(makeRows(40), "2"),
      page(makeRows(80), null),
    );
    const result = await Effect.runPromise(
      Effect.result(readGitHubProjectBoard(runner, { viewUrl })),
    );
    expect(result._tag).toBe("Failure");
    expect(JSON.stringify(result)).toContain("too large");
  });
  it("discards private cards if the same login switches credentials during the read", async () => {
    const runner = gh(meta, page(rows, null));
    runner.credentials.after = "synthetic-B";
    const result = await Effect.runPromise(
      Effect.result(readGitHubProjectBoard(runner, { viewUrl })),
    );
    expect(result._tag).toBe("Failure");
    expect(JSON.stringify(result)).not.toContain("synthetic-");
  });
  it("returns no snapshot after account switch, missing view, changed filter, stalled cursor or a partial GraphQL error", async () => {
    const good = page(rows.slice(30), null);
    const cases = [
      { data: { ...good.data, viewer: { id: "other", login: "other" } } },
      { data: { ...good.data, node: null } },
      { data: { ...good.data, node: { ...good.data.node, view: { ...stamp, filter: "" } } } },
      page([], "cursor"),
      {
        ...good,
        errors: [{ message: "rate limit exceeded. confidential text should stay local" }],
      },
    ];
    for (const last of cases) {
      const runner = gh(meta, page(rows.slice(0, 30), "cursor"), last);
      const result = await Effect.runPromise(
        Effect.result(readGitHubProjectBoard(runner, { viewUrl })),
      );
      expect(result._tag).toBe("Failure");
      expect(JSON.stringify(result)).not.toContain("confidential text");
      expect(JSON.stringify(result)).not.toContain("Card 1");
    }
  });
});
