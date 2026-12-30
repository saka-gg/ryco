import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import { useStore } from "@ryco/client-runtime/state/threads";
import type {
  ChangeRequest,
  ChangeRequestActivity,
  ChangeRequestReviewThread,
  SourceControlChangeRequestDetail,
} from "@ryco/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  LAPTOP,
  minutesAgo,
  NOW,
  project,
  startMachinesHost,
  STUDIO,
  thread,
} from "../../../test/support/chatsHost.ts";
import { createTestClientCache } from "../../../test/support/clientCache.ts";
import { eventually, settle } from "../../../test/support/eventually.ts";
import { purgeEnvironmentDeviceData } from "../../persistence/environmentDevicePurge.ts";
import { offlineReviewsSnapshot } from "../../persistence/offlineReviews.ts";
import type { DiffAnchor } from "../review/model/diffDocument.ts";
import { pullRequestsContract } from "./contract.ts";
import { pullRequestsFeature } from "./feature.ts";

const HEAD = "a".repeat(40);
const at = (minutes: number) => DateTime.makeUnsafe(NOW - minutes * 60_000);

const entry = (number: number, fields: Partial<ChangeRequest> = {}): ChangeRequest => ({
  provider: "github",
  number,
  title: `Change ${number}`,
  url: `https://git.example/acme/app/pull/${number}`,
  baseRefName: "main",
  headRefName: `feature-${number}`,
  state: "open",
  updatedAt: Option.some(at(number)),
  author: "alice",
  ...fields,
});

const RUN = "https://github.com/acme/app/actions/runs/77/job/1";
const check = (name: string, conclusion: string) => ({
  kind: "check-run" as const,
  name,
  status: Option.some("COMPLETED"),
  conclusion: Option.some(conclusion),
  url: Option.some(RUN),
  startedAt: Option.some(at(9)),
  completedAt: Option.some(at(7)),
});

const reviewThread = (
  fields: Partial<ChangeRequestReviewThread> = {},
): ChangeRequestReviewThread => ({
  id: "t1",
  path: "src/list.ts",
  subjectType: "line",
  side: "right",
  line: 12,
  isResolved: false,
  isOutdated: false,
  viewerCanReply: true,
  viewerCanResolve: true,
  viewerCanUnresolve: true,
  comments: [{ id: "c1", author: { login: "carol" }, body: "Why not reuse it?", createdAt: at(5) }],
  totalComments: 1,
  ...fields,
});

function detailOf(
  fields: Partial<SourceControlChangeRequestDetail> = {},
): SourceControlChangeRequestDetail {
  return {
    ...entry(7),
    body: "Adds **the list**.",
    comments: [],
    truncated: false,
    headSha: HEAD,
    additions: 12,
    deletions: 3,
    changedFiles: 1,
    files: [{ path: "src/list.ts", additions: 12, deletions: 3 }],
    checkRollup: [check("Lint", "SUCCESS")],
    mergeability: "mergeable",
    mergeStateStatus: "clean",
    reviewDecision: "approved",
    mergeCapabilities: { merge: true, squash: true, rebase: false },
    deleteBranchOnMerge: true,
    ...fields,
  } as SourceControlChangeRequestDetail;
}

function activityOf(fields: Partial<ChangeRequestActivity> = {}): ChangeRequestActivity {
  return {
    provider: "github",
    number: 7,
    headSha: HEAD,
    viewer: {
      id: "viewer-1",
      login: "bob",
      isAuthor: false,
      canUpdate: true,
      canMerge: true,
      canReview: true,
      canUpdateBranch: true,
      canEnableAutoMerge: true,
      canDisableAutoMerge: true,
    },
    timeline: [
      {
        kind: "comment",
        id: "k1",
        actor: { login: "dave" },
        createdAt: at(8),
        body: "Looks close.",
      },
    ],
    reviewThreads: [reviewThread()],
    timelineTruncated: false,
    ...fields,
  } as ChangeRequestActivity;
}

const PATCH = [
  "diff --git a/src/list.ts b/src/list.ts",
  "--- a/src/list.ts",
  "+++ b/src/list.ts",
  "@@ -10,4 +10,5 @@ export function list() {",
  "   const rows = read();",
  "-  return rows;",
  "+  const shown = rows.filter(isShown);",
  "+  return shown;",
  " }",
  " ",
  "diff --git a/src/old.ts b/src/row.ts",
  "similarity index 90%",
  "rename from src/old.ts",
  "rename to src/row.ts",
  "--- a/src/old.ts",
  "+++ b/src/row.ts",
  "@@ -1 +1 @@",
  "-export const a = 1;",
  "+export const a = 2;",
  "",
].join("\n");

let viewedFiles: Array<{ path: string; state: string }>;
let detail: SourceControlChangeRequestDetail;
let activity: ChangeRequestActivity;
let provider: { kind: string; name: string; baseUrl: string } | null;

const list = vi.fn(async ({ cwd, involvement }: { cwd: string; involvement?: string }) =>
  cwd !== "/work/app"
    ? [entry(90, { title: "Elsewhere" })]
    : involvement === "review-requested"
      ? [entry(8)]
      : involvement === "authored"
        ? [entry(9, { author: "bob" })]
        : [entry(7, { isDraft: true }), entry(8), entry(9, { author: "bob" })],
);
const accepted = async () => ({ detail });
const host = {
  listChangeRequests: list,
  getChangeRequestDetail: vi.fn(async () => detail),
  getChangeRequestActivity: vi.fn(async () => activity),
  getChangeRequestDiff: vi.fn(async (_input: { commitSha?: string }) => PATCH),
  getChangeRequestFilesViewed: vi.fn(async () => ({
    provider: "github",
    number: 7,
    headSha: HEAD,
    capability: { storage: "host" },
    files: viewedFiles,
  })),
  setChangeRequestFileViewed: vi.fn(async (input: { path: string; viewed: boolean }) => ({
    path: input.path,
    state: input.viewed ? "viewed" : "unviewed",
    headSha: HEAD,
  })),
  addChangeRequestComment: vi.fn(async () => ({})),
  replyToReviewThread: vi.fn(async () => ({})),
  setReviewThreadResolved: vi.fn(async () => ({})),
  submitChangeRequestReview: vi.fn(async () => ({})),
  mergeChangeRequest: vi.fn(async () => ({ outcome: "merged" })),
  updateChangeRequest: vi.fn(accepted),
  rerunWorkflow: vi.fn(async () => ({})),
  listIssueAssignees: vi.fn(async () => [
    { login: "alice" },
    { login: "carol", displayName: "Carol Reyes" },
  ]),
  listIssueLabels: vi.fn(async () => [{ name: "bug", color: "d73a4a" }]),
  searchChangeRequests: vi.fn(async () => [entry(41, { title: "Older list" })]),
  searchIssues: vi.fn(async () => []),
};

const repository = (canonicalKey: string, name: string) => ({
  repositoryIdentity: {
    canonicalKey,
    locator: { source: "git-remote", remoteName: "origin", remoteUrl: `https://${canonicalKey}` },
    provider: "github",
    owner: "acme",
    name,
  },
});
const APP = project("app", "app", repository("git.example/acme/app", "app"));
const SITE = project("site", "site", repository("git.example/acme/site", "site"));

const start = (
  storage?: Map<string, string>,
  clientCache?: ReturnType<typeof createTestClientCache>,
) =>
  startMachinesHost(pullRequestsContract, pullRequestsFeature, {
    storage,
    clientCache,
    start: (core) => core.pullRequests.start(),
    api: {
      sourceControl: host,
      vcs: {
        onStatus: (_input: unknown, listener: (status: unknown) => void) => {
          listener({ sourceControlProvider: provider });
          return () => undefined;
        },
      },
    },
  });

type Host = Awaited<ReturnType<typeof start>>;
let machines: Host;

const openList = (fixed: { environmentId: string; projectId: string } | null = null) =>
  machines.open("list", {
    viewId: "list",
    environmentId: fixed?.environmentId ?? null,
    projectId: fixed?.projectId ?? null,
  });
const DETAIL = {
  viewId: "pr",
  environmentId: STUDIO as string,
  projectId: "app",
  number: "7",
  tab: null,
  commit: null,
  file: null,
  line: null,
  side: null,
  reviewHead: null,
  reviewBase: null,
  reviewTarget: null,
};
type Params = (typeof pullRequestsContract)["topics"]["detail"]["params"]["Type"];
const openDetail = (params: Partial<Params> = {}) =>
  machines.open("detail", { ...DETAIL, ...params });
type Detail = ReturnType<typeof openDetail>;

const numbers = (topic: ReturnType<typeof openList>) =>
  topic
    .read()
    .lists.rows.map(({ content }) =>
      content.kind === "heading"
        ? content.title
        : content.kind === "pull-request"
          ? content.reference
          : "foot",
    );
const ready = (topic: Detail) =>
  eventually(() => {
    expect(topic.read().state.header?.title).toBe("Change 7");
    expect(topic.read().state.notice).toBeNull();
  });
const act = (command: Parameters<Host["run"]>[0], payload: Record<string, unknown> = {}) =>
  machines.run(command, { viewId: "pr", ...payload });
const message = (topic: Detail) => topic.read().state.message?.text;
const threadIn = (topic: Detail) =>
  topic
    .read()
    .lists.rows.flatMap(({ content }) => (content.kind === "post" ? content.threads : []))[0];

/** Presses the button of the question on screen. */
const answerQuestion = async (topic: Detail, title?: string) => {
  await eventually(() => expect(topic.read().state.confirmation).not.toBeNull());
  const { confirmation } = topic.read().state;
  if (title !== undefined) expect(confirmation?.title).toBe(title);
  await act("confirm", { id: confirmation!.id });
};

beforeEach(async () => {
  vi.clearAllMocks();
  detail = detailOf();
  activity = activityOf();
  viewedFiles = [
    { path: "src/list.ts", state: "unviewed" },
    { path: "src/row.ts", state: "unviewed" },
  ];
  provider = { kind: "github", name: "GitHub", baseUrl: "https://github.com" };
  machines = await start();
  machines.addMachine(STUDIO, "Mac Studio");
  machines.sync([], { projects: [APP, SITE] });
});

afterEach(() => {
  machines.dispose();
  expect(machines.logged).toEqual([]);
});

describe("the list", () => {
  it("groups one repository's pull requests, and says what each row needs", async () => {
    const topic = openList();
    await eventually(() => expect(topic.read().state.segments).toHaveLength(3));
    expect(topic.read().state).toMatchObject({
      repositoryLabel: "acme/app",
      notice: null,
      empty: null,
      project: { environmentId: STUDIO, projectId: "app" },
    });
    await eventually(() => expect(numbers(topic)).toContain("#8"));
    expect(topic.read().state.segments.find((entry) => entry.segment === "review")?.count).toBe(1);

    await machines.run("selectSegment", { segment: "all" });
    await eventually(() => expect(numbers(topic)).toEqual(expect.arrayContaining(["#7", "#9"])));
    const row = topic.read().lists.rows.find((entry) => entry.id.includes("7"));
    expect(row?.content).toMatchObject({
      kind: "pull-request",
      author: "@alice",
      glyph: { label: "Draft" },
    });
  });

  it("narrows by a filter and takes every filter away again", async () => {
    const topic = openList();
    await machines.run("selectSegment", { segment: "all" });
    await eventually(() => expect(numbers(topic)).toContain("#7"));
    await machines.run("changeFilter", { change: { kind: "hide-drafts", on: true } });
    await eventually(() => expect(numbers(topic)).not.toContain("#7"));
    expect(topic.read().state.filters).toMatchObject({ active: 1, hideDrafts: true });
    await machines.run("changeFilter", { change: { kind: "reset" } });
    await eventually(() => expect(numbers(topic)).toContain("#7"));

    await machines.run("search", { viewId: "list", query: "no such change" });
    await eventually(() => expect(topic.read().state.empty?.title).toBeTruthy());
    await machines.run("search", { viewId: "list", query: null });
    await eventually(() => expect(numbers(topic)).toContain("#7"));
  });

  it("keeps the repository the reader picked, and shows its saved rows offline", async () => {
    const topic = openList();
    await eventually(() => expect(topic.read().state.repositories).toHaveLength(2));
    const site = topic.read().state.repositories.find((entry) => entry.title === "acme/site");
    await machines.run("selectRepository", { repositoryId: site!.id });
    await machines.run("selectSegment", { segment: "all" });
    await eventually(() => expect(numbers(topic)).toContain("#90"));
    expect(topic.read().state.repositoryId).toBe(site!.id);

    machines.goOffline(STUDIO);
    await eventually(() =>
      expect(topic.read().state.notice?.text).toContain("Mac Studio is offline."),
    );
    expect(numbers(topic)).toContain("#90");
    expect(topic.read().state.notice?.action).toBeNull();
  });

  it("offers the machines that have a repository, and the chosen one's alone", async () => {
    machines.addMachine(LAPTOP, "MacBook");
    machines.sync([], { environmentId: LAPTOP, projects: [SITE] });
    const topic = openList();
    await eventually(() =>
      expect(topic.read().state.machines.map((machine) => machine.label)).toEqual(
        expect.arrayContaining(["Mac Studio", "MacBook"]),
      ),
    );
    await machines.run("selectMachine", { environmentId: LAPTOP });
    await eventually(() =>
      expect(topic.read().state.repositories.map((entry) => entry.title)).toEqual(["acme/site"]),
    );
  });

  it("asks the host again on pull to refresh, not on its own", async () => {
    const topic = openList({ environmentId: STUDIO, projectId: "app" });
    await eventually(() => expect(topic.read().lists.rows.length).toBeGreaterThan(0));
    await settle();
    const asked = list.mock.calls.length;
    await machines.run("refresh", { viewId: "list" });
    expect(list.mock.calls.length).toBeGreaterThan(asked);
    expect(list.mock.calls.length - asked).toBeLessThanOrEqual(3);
  });

  it("says why the list cannot be read, in the host's words, and reads it again", async () => {
    const answers = list.getMockImplementation()!;
    list.mockRejectedValue(
      new Error("Source control provider github failed in listChangeRequests: The server is busy."),
    );
    const topic = openList();
    await eventually(() =>
      expect(topic.read().state.empty).toMatchObject({
        kind: "card",
        detail: "The server is busy.",
        retryLabel: "Try again",
        resetLabel: null,
      }),
    );
    list.mockImplementation(answers);
    await machines.run("refresh", { viewId: "list" });
    await eventually(() => expect(numbers(topic)).toContain("#7"));
    expect(topic.read().state.empty).toBeNull();
  });

  it("keeps the rows that were read when the whole list was refused", async () => {
    const answers = list.getMockImplementation()!;
    list.mockImplementation(async (input) => {
      if (input.involvement === undefined) throw new Error("The server is busy.");
      return answers(input);
    });
    const topic = openList();
    await eventually(() => expect(numbers(topic)).toEqual(expect.arrayContaining(["#8", "#9"])));
    await eventually(() =>
      expect(topic.read().state).toMatchObject({
        empty: null,
        notice: { text: "The server is busy.", action: { kind: "retry" } },
      }),
    );
    list.mockImplementation(answers);
  });

  it("does not say there are no repositories before a machine was reached", async () => {
    machines.addMachine(LAPTOP, "MacBook");
    machines.goOffline(LAPTOP);
    machines.goOffline(STUDIO);
    useStore.setState(useStore.getInitialState(), true);
    const topic = openList();
    await eventually(() =>
      expect(topic.read().state.empty).toMatchObject({
        kind: "plain",
        title: "No machine is connected",
        retryLabel: null,
      }),
    );
    // Reached, but its list has not arrived.
    machines.addMachine(STUDIO, "Mac Studio");
    await eventually(() => expect(topic.read().state.empty?.kind).toBe("loading-rows"));
    machines.sync([], { projects: [] });
    await eventually(() => expect(topic.read().state.empty?.title).toBe("No repositories"));
  });

  it("offers no segments where the host cannot tell them apart", async () => {
    provider = { kind: "unknown", name: "Unknown", baseUrl: "https://git.example" };
    const topic = openList();
    await eventually(() => expect(topic.read().state.repositoryLabel).toBe("acme/app"));
    expect(topic.read().state).toMatchObject({ segments: [], segment: "all" });
  });
});

describe("one pull request", () => {
  it("shows its header, checks, people and conversation", async () => {
    detail = detailOf({
      reviewerStates: [{ login: "carol", kind: "user", state: "approved" }],
      labels: [{ name: "bug", color: "d73a4a" }],
    } as Partial<SourceControlChangeRequestDetail>);
    const topic = openDetail();
    await ready(topic);
    const { state, lists } = topic.read();
    expect(state).toMatchObject({
      title: "#7",
      blocked: null,
      header: {
        repository: "acme/app",
        branches: "feature-7 → main",
        files: "1 file",
        diff: { additions: 12, deletions: 3 },
        openLabel: "Open on GitHub",
        menuLabel: "Actions for #7",
        copyWebLink: null,
      },
      checks: { summary: "All 1 passed" },
      people: { reviewers: [{ login: "carol", state: { tone: "success" } }] },
      commentPrompt: "Write a comment…",
      message: null,
    });
    expect(lists.rows[0]?.content).toEqual({ kind: "description", body: "Adds **the list**." });
    expect(threadIn(topic)).toMatchObject({
      location: "src/list.ts:12",
      replyLabel: "Reply",
      resolve: { label: "Resolve", resolves: true },
    });

    await act("selectTab", { tab: "checks" });
    await eventually(() => expect(topic.read().state.tab).toBe("checks"));
    expect(topic.read().lists.rows.map(({ content }) => content.kind)).toEqual([
      "section",
      "check",
    ]);
    expect(topic.read().state.rerun).toBeNull();
    await act("selectTab", { tab: "files" });
    await eventually(() =>
      expect(topic.read().lists.rows[0]?.content).toMatchObject({ kind: "file", name: "list.ts" }),
    );
  });

  it("lists the chats that work on it, on every machine with the repository", async () => {
    const worktree = (id: string, prNumber: number) => ({
      worktreeId: id,
      projectId: "app",
      branch: `feature-${prNumber}`,
      worktreePath: `/work/${id}`,
      origin: "branch",
      prNumber,
      issueNumber: null,
      prTitle: null,
      issueTitle: null,
      createdAt: minutesAgo(60),
      updatedAt: minutesAgo(60),
      archivedAt: null,
      manualPosition: 0,
    });
    const chat = (id: string, worktreeId: string, minutes: number, fields = {}) =>
      thread(id, { projectId: "app", worktreeId, updatedAt: minutesAgo(minutes), ...fields });
    machines.sync(
      [
        chat("old", "w7", 30),
        chat("new", "w7", 3),
        chat("other", "w8", 1),
        chat("done", "w7", 2, { archivedAt: minutesAgo(1) }),
      ],
      { projects: [APP], worktrees: [worktree("w7", 7), worktree("w8", 8)] },
    );
    const topic = openDetail();
    await ready(topic);
    const { chats } = topic.read().state;
    expect(chats.map((entry) => entry.threadId)).toEqual(["new", "old"]);
    expect(chats[0]?.detail).toContain("Mac Studio · ");
  });

  it("speaks the chosen language, also in rows that are already there", async () => {
    const [topic, list] = [openDetail(), openList()];
    await ready(topic);
    await eventually(() => expect(numbers(list)).not.toEqual([]));
    try {
      await i18n.select(resolveLocaleSelection("de", []));
      await settle();
      expect(topic.read().state).toMatchObject({
        header: { files: "1 Datei", diff: { accessibilityLabel: "12 hinzugefügt, 3 entfernt" } },
        people: { reviewersTitle: "Reviewer", noLabels: "Keine" },
        commentPrompt: "Kommentar schreiben …",
      });
      expect(threadIn(topic)).toMatchObject({ replyLabel: "Antworten" });
      expect(list.read().state.words).toMatchObject({ cancel: "Abbrechen" });
      expect(
        list
          .read()
          .lists.rows.some(
            ({ content }) =>
              content.kind === "pull-request" && content.startChatLabel === "Chat starten",
          ),
      ).toBe(true);
    } finally {
      await i18n.select(resolveLocaleSelection("en", []));
    }
  });

  it("says when the checkout is not known", async () => {
    const topic = openDetail({ projectId: "gone" });
    await eventually(() =>
      expect(topic.read().state.blocked?.title).toBe("Pull request unavailable"),
    );
  });

  it("holds a link to another revision until the reader takes the current one", async () => {
    const topic = openDetail({
      tab: "conversation",
      reviewHead: "b".repeat(40),
      reviewBase: null,
      reviewTarget: "main",
    });
    await eventually(() =>
      expect(topic.read().state.blocked?.title).toBe("Review position unavailable"),
    );
    expect(topic.read().lists.rows).toEqual([]);
    expect(topic.read().state.bar?.merge?.enabled ?? false).toBe(false);
    await act("openCurrent");
    await ready(topic);
    expect(topic.read().state.blocked).toBeNull();
  });

  it("keeps the screen as it is while it reads the same revision again", async () => {
    const topic = openDetail();
    await ready(topic);
    await act("openSheet", { kind: "review", threadId: null });
    await eventually(() => expect(topic.read().state.sheet?.editable).toBe(true));
    await act("editSheet", { title: null, body: "Written before" });
    await act("selectSheetOption", { id: "request_changes" });
    const answer = Promise.withResolvers<SourceControlChangeRequestDetail>();
    host.getChangeRequestDetail.mockReturnValueOnce(answer.promise);
    const refreshed = act("refresh");
    await eventually(() => expect(topic.read().state.bar?.review?.enabled).toBe(false));
    expect(topic.read().state).toMatchObject({
      notice: null,
      message: null,
      commentPrompt: "Write a comment…",
      sheet: { editable: true, canSubmit: false, notes: [], bodyText: "Written before" },
    });
    const verdict = () => topic.read().state.sheet?.options.find((option) => option.selected)?.id;
    expect(verdict()).toBe("request_changes");
    // What is typed meanwhile is stored at once, and nothing is sent.
    await act("editSheet", { title: null, body: "Typed meanwhile" });
    await eventually(() => expect(topic.read().state.sheet?.bodyText).toBe("Typed meanwhile"));
    await act("closeSheet");
    expect(host.submitChangeRequestReview).not.toHaveBeenCalled();
    answer.resolve(detailOf());
    await refreshed;
    await eventually(() => expect(topic.read().state.bar?.review?.enabled).toBe(true));
    await act("openSheet", { kind: "review", threadId: null });
    await eventually(() =>
      expect(topic.read().state.sheet).toMatchObject({
        bodyText: "Typed meanwhile",
        canSubmit: true,
      }),
    );
  });

  it("does not send for a revision the reader has not seen", async () => {
    const topic = openDetail();
    await ready(topic);
    detail = detailOf({ headSha: "c".repeat(40) });
    activity = activityOf({ headSha: "c".repeat(40) });
    await act("refresh");
    await eventually(() =>
      expect(topic.read().state.notice).toEqual({
        text: "New commits since you opened this.",
        action: { kind: "use-latest", label: "Use latest" },
      }),
    );
    expect(topic.read().state.bar?.merge?.enabled).toBe(false);
    await act("openSheet", { kind: "merge", threadId: null });
    expect(topic.read().state.sheet).toBeNull();
    await act("answerNotice");
    await eventually(() => expect(topic.read().state.bar?.merge?.enabled).toBe(true));
  });
});

describe("the files", () => {
  const FILES = { tab: "files" } as const;
  const openFile = (path: string, params: Partial<Params> = {}) =>
    machines.open("file", { ...DETAIL, file: path, ...params, path });
  const files = (topic: Detail) =>
    topic.read().lists.rows.flatMap(({ content }) => (content.kind === "file" ? [content] : []));
  const COMMIT = "d".repeat(40);
  const withCommit = () => {
    detail = detailOf({
      commits: [
        {
          oid: COMMIT,
          shortOid: "ddddddd",
          messageHeadline: "Filter the list",
          author: "alice",
        },
      ],
    } as Partial<SourceControlChangeRequestDetail>);
  };

  it("lists every changed file with its counts, and marks one viewed on the host", async () => {
    const topic = openDetail(FILES);
    await eventually(() =>
      expect(topic.read().state.progress).toMatchObject({
        label: "0 of 2 files viewed",
        openLabel: "Review the files",
        path: "src/list.ts",
      }),
    );
    expect(files(topic)).toMatchObject([
      {
        name: "list.ts",
        directory: "src/",
        status: { kind: "modified" },
        additions: 2,
        deletions: 1,
        viewed: { on: false, enabled: true },
      },
      { name: "row.ts", status: { kind: "renamed" } },
    ]);
    await act("setViewed", { path: "src/list.ts", viewed: true });
    expect(host.setChangeRequestFileViewed).toHaveBeenCalledWith({
      cwd: "/work/app",
      reference: "7",
      path: "src/list.ts",
      viewed: true,
      expectedHeadSha: HEAD,
    });
    await eventually(() =>
      expect(topic.read().state.progress).toMatchObject({
        viewed: 1,
        openLabel: "Continue with row.ts",
      }),
    );
  });

  it("groups them as the review guide does, with what needs a careful look first", async () => {
    const patch = (path: string) =>
      `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-a\n+b\n`;
    host.getChangeRequestDiff.mockResolvedValueOnce(
      ["src/list.ts", "src/auth/token.ts", "src/list.test.ts", "README.md"].map(patch).join(""),
    );
    const topic = openDetail(FILES);
    await eventually(() =>
      expect(
        topic
          .read()
          .lists.rows.map(({ content }) =>
            content.kind === "section" ? content.title : content.kind === "file" && content.path,
          ),
      ).toEqual([
        "Review first",
        "src/auth/token.ts",
        "Code and configuration",
        "src/list.ts",
        "Tests",
        "src/list.test.ts",
        "Docs, generated files and metadata",
        "README.md",
      ]),
    );
    const file = openFile("src/auth/token.ts");
    await eventually(() => expect(file.read().state.nextFile).toBe("src/list.ts"));
  });

  it("takes a mark back that the host refused, says why, and lets it be tried again", async () => {
    const topic = openDetail(FILES);
    await eventually(() => expect(files(topic)[0]?.viewed?.enabled).toBe(true));
    host.setChangeRequestFileViewed.mockRejectedValueOnce(new Error("The server is busy."));
    await act("setViewed", { path: "src/list.ts", viewed: true });
    await eventually(() => expect(message(topic)).toBe("The server is busy."));
    await eventually(() =>
      expect(files(topic)[0]?.viewed).toMatchObject({ on: false, enabled: true }),
    );
  });

  it("shows one file's lines and the way through the others", async () => {
    const topic = openFile("src/list.ts");
    await eventually(() => expect(topic.read().lists.diff).toHaveLength(1));
    const { state, lists } = topic.read();
    expect(state).toMatchObject({
      title: "#7",
      name: "list.ts",
      detail: "1 of 2",
      additions: 2,
      deletions: 1,
      previousFile: null,
      nextFile: "src/row.ts",
      message: null,
      blocked: null,
      canShare: true,
    });
    expect(lists.diff[0]?.value).toMatchObject({
      kinds: "@ -++  ",
      language: "ts",
      sections: [{ line: 0, oldLine: 10, newLine: 10, gap: null, label: "9 unchanged lines" }],
    });
    await eventually(() =>
      expect(topic.read().state.advance).toEqual({
        label: "Viewed · Next",
        marks: true,
        path: "src/row.ts",
      }),
    );
    await act("setViewed", { path: "src/list.ts", viewed: true });
    await eventually(() => expect(topic.read().state.viewed?.on).toBe(true));
    expect(topic.read().state.advance).toMatchObject({ label: "Next unviewed file" });
    expect(await act("patch", { path: "src/list.ts" })).toMatchObject({
      value: {
        fileName: "list.ts.patch",
        text: expect.stringContaining("+  return shown;"),
      },
    });
  });

  it("agrees with the list about what was viewed", async () => {
    const list = openDetail({ ...FILES, viewId: "list" });
    const topic = openFile("src/row.ts");
    await eventually(() => expect(topic.read().state.viewed?.enabled).toBe(true));
    await eventually(() => expect(files(list)[1]?.viewed?.on).toBe(false));
    await act("setViewed", { path: "src/row.ts", viewed: true });
    await eventually(() => expect(files(list)[1]?.viewed?.on).toBe(true));
  });

  it("keeps a mark that was on its way when its screen closed", async () => {
    const written = Promise.withResolvers<void>();
    host.setChangeRequestFileViewed.mockImplementationOnce(async ({ path }) => {
      await written.promise;
      return { path, state: "viewed", headSha: HEAD };
    });
    const topic = openFile("src/row.ts");
    await eventually(() => expect(topic.read().state.viewed?.enabled).toBe(true));
    const marked = act("setViewed", { path: "src/row.ts", viewed: true });
    await eventually(() => expect(topic.read().state.viewed?.on).toBe(true));
    topic.close();
    const list = openDetail({ ...FILES, viewId: "list" });
    await eventually(() => expect(files(list)[1]?.viewed?.on).toBe(true));
    written.resolve();
    await marked;
    expect(files(list)[1]?.viewed?.on).toBe(true);
  });

  it("opens one commit's changes, which cannot be marked", async () => {
    withCommit();
    const commits = openDetail({ tab: "commits", viewId: "commits" });
    await eventually(() =>
      expect(commits.read().lists.rows[0]?.content).toMatchObject({ kind: "commit", opens: true }),
    );
    const { revision } = commits.read().state;
    const pins = {
      ...FILES,
      commit: COMMIT,
      reviewHead: revision!.head,
      reviewBase: revision!.base,
      reviewTarget: revision!.target,
    };
    const topic = openDetail(pins);
    await eventually(() => expect(files(topic)).toHaveLength(2));
    expect(topic.read().state).toMatchObject({
      commit: {
        title: "Filter the list",
        detail: "ddddddd · alice",
        allLabel: "All changes of #7",
      },
      progress: null,
      bar: null,
      message: null,
    });
    expect(files(topic)[0]?.viewed).toBeNull();
    expect(host.getChangeRequestDiff.mock.lastCall?.[0]).toMatchObject({ commitSha: COMMIT });
    await act("openCurrent");
    await eventually(() => expect(topic.read().state.commit).toBeNull());
  });

  describe("kept for offline", () => {
    const pins = { reviewHead: HEAD, reviewTarget: "main", reviewBase: "b".repeat(40) };
    const offline = (topic: Detail) => topic.read().state.offline;
    const away = async () => {
      machines.goOffline(STUDIO);
      await eventually(() =>
        expect(useStore.getState().environmentStateById[STUDIO]?.bootstrapComplete).toBe(false),
      );
    };
    beforeEach(() => {
      detail = detailOf({ baseSha: pins.reviewBase, changedFiles: 2 });
    });

    it("keeps the changes, and reads them while the machine is away", async () => {
      const topic = openDetail(FILES);
      await eventually(() =>
        expect(offline(topic)).toMatchObject({ saved: false, action: { keeps: true } }),
      );
      await act("keepPatch", { keep: true });
      await eventually(() =>
        expect(offline(topic)).toMatchObject({ saved: true, action: { keeps: false } }),
      );
      topic.close();
      const usage = await machines.core.savedContent.usage([
        { environmentId: STUDIO, label: "Mac Studio" },
      ]);
      expect(usage[0]?.pullRequests).toBe(1);

      // Another start of the app, with nothing but what the phone kept.
      const { storage, clientCache } = machines;
      await eventually(async () => {
        const kept = await clientCache.getAllAsync<{ query_key: string }>(
          "SELECT query_key FROM saved_queries",
          [],
        );
        expect(kept.filter((row) => row.query_key.includes("/detail/"))).toHaveLength(1);
      });
      machines.dispose();
      host.getChangeRequestDiff.mockClear();
      machines = await start(storage, clientCache);
      machines.addMachine(STUDIO, "Mac Studio");
      machines.sync([], { projects: [APP, SITE] });
      await away();
      const again = openDetail(FILES);
      await eventually(() => expect(files(again)).toHaveLength(2));
      expect(offline(again)).toMatchObject({ saved: true, action: null });
      expect(offline(again)?.text).toContain("you saved");
      const file = openFile("src/list.ts", { ...pins, viewId: "file" });
      await eventually(() => expect(file.read().lists.diff).toHaveLength(1));
      expect(file.read().state).toMatchObject({ blocked: null, message: null, commenting: null });
      expect(host.getChangeRequestDiff).not.toHaveBeenCalled();
    });

    it("reads them after a start that never reached the machine", async () => {
      const topic = openDetail(FILES);
      await eventually(() => expect(offline(topic)?.action?.keeps).toBe(true));
      await act("keepPatch", { keep: true });
      await eventually(() => expect(offline(topic)?.saved).toBe(true));
      topic.close();
      const { storage, clientCache } = machines;
      await eventually(async () => {
        const kept = await clientCache.getAllAsync<{ query_key: string }>(
          "SELECT query_key FROM saved_queries",
          [],
        );
        expect(kept.filter((row) => row.query_key.includes("/detail/"))).toHaveLength(1);
      });
      machines.dispose();
      useStore.setState(useStore.getInitialState(), true);
      machines = await start(storage, clientCache);
      machines.addMachine(STUDIO, "Mac Studio");
      machines.goOffline(STUDIO);
      useStore.setState(useStore.getInitialState(), true);
      const list = openList();
      await eventually(() =>
        expect(list.read().state.offline?.items).toMatchObject([
          { environmentId: STUDIO, projectId: DETAIL.projectId, number: "7" },
        ]),
      );
      expect(list.read().state.offline?.items[0]?.reference).toMatch(/^\S+ #7$/u);
      const again = openDetail(FILES);
      await eventually(() => expect(files(again)).toHaveLength(2));
      expect(again.read().state.blocked).toBeNull();
      expect(offline(again)?.text).toContain("you saved");
    });

    it("lets go of the copy once the pull request has moved on", async () => {
      const topic = openDetail(FILES);
      await eventually(() => expect(offline(topic)?.action?.keeps).toBe(true));
      await act("keepPatch", { keep: true });
      await eventually(() => expect(offline(topic)?.saved).toBe(true));
      const moved = "c".repeat(40);
      detail = detailOf({ headSha: moved, baseSha: pins.reviewBase, changedFiles: 2 });
      activity = activityOf({ headSha: moved });
      await machines.run("refresh", { viewId: "pr" });
      await eventually(() => expect(offlineReviewsSnapshot().entries).toEqual([]));
    });

    it("names the kept ones the saved list has not, while the machine is away", async () => {
      const topic = openDetail(FILES);
      await eventually(() => expect(offline(topic)?.action?.keeps).toBe(true));
      await act("keepPatch", { keep: true });
      await eventually(() => expect(offline(topic)?.saved).toBe(true));
      topic.close();
      const prs = openList();
      await machines.run("selectSegment", { segment: "review" });
      await eventually(() => expect(numbers(prs)).toContain("#8"));
      expect(prs.read().state.offline).toBeNull();
      await away();
      await eventually(() =>
        expect(prs.read().state.offline?.items).toMatchObject([{ number: "7", reference: "#7" }]),
      );
      await purgeEnvironmentDeviceData(STUDIO, "clear");
      await eventually(() => expect(prs.read().state.offline).toBeNull());
    });
  });

  it("shows a linked line only where the changes still have it", async () => {
    const pins = { reviewHead: HEAD, reviewTarget: "main", side: "right" };
    const topic = openFile("src/list.ts", { ...pins, line: "11", viewId: "there" });
    await eventually(() =>
      expect(topic.read().state).toMatchObject({
        blocked: null,
        linked: { line: 11, side: "right" },
      }),
    );
    const gone = openFile("src/list.ts", { ...pins, line: "400", viewId: "gone" });
    await eventually(() => expect(gone.read().state.blocked?.busy).toBe(false));
    expect(gone.read().state.blocked?.openCurrentLabel).toBeTruthy();
    expect(gone.read().lists.diff).toEqual([]);
  });

  it("says when the host does not send the changes, and where to read them", async () => {
    host.getChangeRequestDiff.mockRejectedValue(
      new Error("HTTP 406: the diff exceeded the maximum number of lines (20000)"),
    );
    try {
      const topic = openFile("src/list.ts");
      await eventually(() =>
        expect(topic.read().state.message).toMatchObject({
          title: "Too large to show",
          retryLabel: null,
          open: { label: "Open on GitHub", url: "https://git.example/acme/app/pull/7/files" },
        }),
      );
    } finally {
      host.getChangeRequestDiff.mockImplementation(async () => PATCH);
    }
  });
});

describe("comments on lines", () => {
  const LIST = "src/list.ts";
  const openFile = () =>
    machines.open("file", { ...DETAIL, viewId: "pr", file: LIST, path: LIST, tab: "files" });
  type File = ReturnType<typeof openFile>;
  const right = (line: number) => ({ line, side: "right" as const });
  const left = (line: number) => ({ line, side: "left" as const });
  const comments = (topic: File) => topic.read().lists.comments;
  const drafts = (topic: File) =>
    comments(topic).flatMap(({ content }) => (content.kind === "draft" ? [content.value] : []));
  const both = async () => {
    const topic = openFile();
    const screen = openDetail({ file: LIST, tab: "files" });
    await ready(screen);
    await eventually(() => expect(topic.read().state.commenting).not.toBeNull());
    return { topic, screen };
  };
  const write = async (
    topic: File,
    body: string,
    from: DiffAnchor = right(12),
    to: DiffAnchor = right(12),
  ) => {
    const count = drafts(topic).length;
    await act("commentOnLines", { path: LIST, from, to });
    await act("submitSheet", { title: null, body });
    await eventually(() => expect(drafts(topic)).toHaveLength(count + 1));
  };

  it("puts each thread under its line, and what has none at the ends", async () => {
    activity = activityOf({
      reviewThreads: [
        reviewThread({ line: 12, startLine: 11 }),
        reviewThread({ id: "t2", line: 300 }),
        reviewThread({ id: "t3", line: 12, isOutdated: true }),
        reviewThread({ id: "t4", line: 11, side: "left" }),
        reviewThread({ id: "t5", line: null, subjectType: "file" }),
        reviewThread({ id: "t6", path: "src/row.ts", line: 1 }),
      ],
    });
    const { topic } = await both();
    expect(
      comments(topic).map(({ id, place, anchor, content }) => [
        id,
        place,
        anchor,
        content.kind === "thread" && content.value.location,
      ]),
    ).toEqual([
      ["thread:t1", "line", right(12), "Lines 11–12"],
      ["thread:t2", "end", null, "Line 300"],
      ["thread:t3", "end", null, ""],
      ["thread:t4", "line", left(11), "Old line 11"],
      ["thread:t5", "top", null, ""],
    ]);
    expect(topic.read().state.comments).toMatchObject({ count: 5 });
    const row = openDetail({ viewId: "list", tab: "files" });
    await eventually(() =>
      expect(
        row.read().lists.rows.map(({ content }) => content.kind === "file" && content.comments),
      ).toEqual(["5 comments", "1 comment"]),
    );
  });

  it("leads from the conversation to a thread's line", async () => {
    const topic = openDetail();
    await ready(topic);
    expect(threadIn(topic)?.opens).toEqual({ path: LIST, line: "12", side: "right" });
  });

  it("keeps a comment on this phone, quotes its lines, and changes and deletes it", async () => {
    const { topic, screen } = await both();
    await act("commentOnLines", { path: LIST, from: left(11), to: right(12) });
    await eventually(() =>
      expect(screen.read().state.sheet).toMatchObject({
        kind: "line-comment",
        canSubmit: false,
        discardLabel: null,
        quote: {
          // Hosts count a comment's lines on one side.
          label: "list.ts · Lines 11–12",
          kinds: "++",
          text: "  const shown = rows.filter(isShown);\n  return shown;",
        },
      }),
    );
    await act("editSheet", { title: null, body: "Why twice?" });
    await eventually(() => expect(screen.read().state.sheet?.canSubmit).toBe(true));
    await act("submitSheet", { title: null, body: "Why twice?" });
    await eventually(() => expect(screen.read().state.sheet).toBeNull());
    expect(comments(topic)[1]).toMatchObject({
      place: "line",
      anchor: right(12),
      content: { kind: "draft", value: { label: "In your review", body: "Why twice?" } },
    });
    expect(topic.read().state.reviewLabel).toBe("Review · 1");
    expect(host.submitChangeRequestReview).not.toHaveBeenCalled();

    const { commentId } = drafts(topic)[0]!;
    await act("editComment", { commentId });
    await eventually(() =>
      expect(screen.read().state.sheet).toMatchObject({
        title: "Edit comment",
        bodyText: "Why twice?",
        quote: { kinds: "++" },
      }),
    );
    await act("submitSheet", { title: null, body: "Once is enough." });
    await eventually(() => expect(drafts(topic)[0]?.body).toBe("Once is enough."));

    await act("editComment", { commentId });
    await act("ask", { about: "discard-draft" });
    await eventually(() => expect(screen.read().state.confirmation?.destructive).toBe(true));
    expect(drafts(topic)).toHaveLength(1);
    await act("confirm", { id: screen.read().state.confirmation!.id });
    await eventually(() => expect(drafts(topic)).toHaveLength(0));
    expect(screen.read().state.sheet).toBeNull();
    expect(topic.read().state.reviewLabel).toBeNull();
  });

  it("takes no comment on lines that are not shown together", async () => {
    const { screen } = await both();
    await act("commentOnLines", { path: LIST, from: right(12), to: right(300) });
    await settle();
    expect(screen.read().state.sheet).toBeNull();
  });

  it("asks before a review with its comments goes out, and keeps it when the host refuses", async () => {
    const { topic, screen } = await both();
    await write(topic, "First.", right(11), right(12));
    await write(topic, "Second.", left(11), left(11));
    await act("openSheet", { kind: "review", threadId: null });
    await act("submitSheet", { title: null, body: "" });
    await eventually(() => expect(screen.read().state.confirmation).not.toBeNull());
    expect(screen.read().state.confirmation?.message).toContain("2 line comments");
    expect(host.submitChangeRequestReview).not.toHaveBeenCalled();
    await act("cancelQuestion");
    await eventually(() => expect(screen.read().state.confirmation).toBeNull());
    expect(host.submitChangeRequestReview).not.toHaveBeenCalled();

    host.submitChangeRequestReview.mockRejectedValueOnce(new Error("The server is busy."));
    await act("submitSheet", { title: null, body: "" });
    await answerQuestion(screen);
    await eventually(() => expect(screen.read().state.sheet?.error).toBe("The server is busy."));
    expect(drafts(topic)).toHaveLength(2);

    await act("submitSheet", { title: null, body: "" });
    await answerQuestion(screen);
    await eventually(() => expect(drafts(topic)).toHaveLength(0));
    expect(host.submitChangeRequestReview).toHaveBeenLastCalledWith(
      expect.objectContaining({
        event: "comment",
        expectedHeadSha: HEAD,
        comments: [
          expect.objectContaining({
            path: LIST,
            line: 12,
            side: "right",
            startLine: 11,
            startSide: "right",
            body: "First.",
          }),
          expect.objectContaining({ path: LIST, line: 11, side: "left", body: "Second." }),
        ],
      }),
    );
  });

  it("sends a review once, from whichever of its screens, and says there when it is refused", async () => {
    const { topic, screen } = await both();
    await write(topic, "Once.");
    let refuse = () => {};
    host.submitChangeRequestReview.mockImplementationOnce(
      () => new Promise((_, reject) => (refuse = () => reject(new Error("The server is busy.")))),
    );
    await act("openSheet", { kind: "review", threadId: null });
    await act("submitSheet", { title: null, body: "" });
    await answerQuestion(screen);
    await act("closeSheet");

    const other = openDetail({ viewId: "other" });
    await ready(other);
    await act("openSheet", { viewId: "other", kind: "review", threadId: null });
    await act("ask", { viewId: "other", about: "approve" });
    await settle();
    expect(other.read().state).toMatchObject({ sheet: null, confirmation: null });
    // What is on its way is not changed under it.
    expect(drafts(topic)[0]?.editLabel).toBeNull();

    refuse();
    await eventually(() => expect(message(other)).toBe("The server is busy."));
    expect(host.submitChangeRequestReview).toHaveBeenCalledTimes(1);
    expect(drafts(topic)[0]?.editLabel).not.toBeNull();
  });

  it("holds a file opened after a push to the commits the reader has seen", async () => {
    const screen = openDetail({ viewId: "list" });
    await ready(screen);
    const next = "b".repeat(40);
    detail = detailOf({ headSha: next } as Partial<SourceControlChangeRequestDetail>);
    activity = activityOf({ headSha: next } as Partial<ChangeRequestActivity>);
    await act("refresh", { viewId: "list" });
    await eventually(() => expect(screen.read().state.notice?.action?.kind).toBe("use-latest"));

    const topic = openFile();
    const over = openDetail({ file: LIST, tab: "files" });
    await eventually(() => expect(over.read().state.notice?.action?.kind).toBe("use-latest"));
    expect(topic.read().state.commenting).toBeNull();
    await act("answerNotice");
    await eventually(() => expect(topic.read().state.commenting).not.toBeNull());
    expect(screen.read().state.notice).toBeNull();
  });

  it("lists a comment whose file left the changes, to change or delete it", async () => {
    const { topic } = await both();
    await write(topic, "Where did it go?");
    const screen = openDetail({ viewId: "list", tab: "files" });
    const stray = () =>
      screen
        .read()
        .lists.rows.flatMap(({ content }) => (content.kind === "draft" ? [content.value] : []));
    await eventually(() => expect(screen.read().lists.rows).toHaveLength(2));
    expect(stray()).toEqual([]);
    host.getChangeRequestDiff.mockImplementation(async () => PATCH.slice(PATCH.indexOf("diff", 5)));
    try {
      await act("refresh", { viewId: "list" });
      await eventually(() =>
        expect(stray()).toMatchObject([{ detail: LIST, body: "Where did it go?" }]),
      );
      await act("editComment", { viewId: "list", commentId: stray()[0]!.commentId });
      await eventually(() =>
        expect(screen.read().state.sheet).toMatchObject({
          bodyText: "Where did it go?",
          discardLabel: "Delete comment",
        }),
      );
    } finally {
      host.getChangeRequestDiff.mockImplementation(async () => PATCH);
    }
  });

  it("lists the comments of a file whose lines are all hidden", async () => {
    const start = PATCH.indexOf("@@");
    const spaces = `${PATCH.slice(0, start)}@@ -11 +11 @@\n-return rows;\n+  return rows;\n`;
    host.getChangeRequestDiff.mockImplementation(async () => spaces);
    try {
      const { topic } = await both();
      await write(topic, "Only spaces?", right(11), right(11));
      const screen = openDetail({ viewId: "list", tab: "files" });
      const stray = () =>
        screen.read().lists.rows.filter(({ content }) => content.kind === "draft").length;
      await ready(screen);
      expect(stray()).toBe(0);
      await machines.core.preferences.updatePreferences({ diffHidesWhitespace: true });
      await eventually(() => expect(topic.read().state.message?.title).toBeTruthy());
      await eventually(() => expect(stray()).toBe(1));
    } finally {
      host.getChangeRequestDiff.mockImplementation(async () => PATCH);
    }
  });

  it("still takes a comment that was being written when somebody pushed", async () => {
    const { topic, screen } = await both();
    await act("commentOnLines", { path: LIST, from: right(12), to: right(12) });
    await act("editSheet", { title: null, body: "Half a thought" });
    const next = "b".repeat(40);
    detail = detailOf({ headSha: next } as Partial<SourceControlChangeRequestDetail>);
    activity = activityOf({ headSha: next } as Partial<ChangeRequestActivity>);
    await act("refresh");
    await eventually(() => expect(screen.read().state.notice?.action?.kind).toBe("use-latest"));
    expect(screen.read().state.sheet).toMatchObject({
      bodyText: "Half a thought",
      canSubmit: true,
    });
    await act("submitSheet", { title: null, body: "Half a thought, finished" });
    await eventually(() => expect(screen.read().state.sheet).toBeNull());
    await act("answerNotice");
    await eventually(() =>
      expect(drafts(topic)).toMatchObject([{ body: "Half a thought, finished" }]),
    );
  });

  it("still changes a comment that was being edited when the machine went away", async () => {
    const { topic, screen } = await both();
    await write(topic, "Before.");
    await act("editComment", { commentId: drafts(topic)[0]!.commentId });
    await eventually(() => expect(screen.read().state.sheet?.title).toBe("Edit comment"));
    machines.goOffline(STUDIO);
    await eventually(() =>
      expect(useStore.getState().environmentStateById[STUDIO]?.bootstrapComplete).toBe(false),
    );
    await act("editSheet", { title: null, body: "After." });
    await eventually(() => expect(screen.read().state.sheet?.canSubmit).toBe(true));
    await act("submitSheet", { title: null, body: "After." });
    await eventually(() => expect(screen.read().state.sheet).toBeNull());
    await eventually(() => {
      const kept = [...machines.storage.values()].join();
      expect(kept).toContain("After.");
      expect(kept).not.toContain("Before.");
    });
  });

  it("brings the comments back after the app was closed", async () => {
    const { topic } = await both();
    await write(topic, "Kept.");
    await eventually(() => expect([...machines.storage.values()].join()).toContain("Kept."));
    machines.dispose();
    machines = await start(machines.storage);
    machines.addMachine(STUDIO, "Mac Studio");
    machines.sync([], { projects: [APP] });
    const again = await both();
    await eventually(() =>
      expect(drafts(again.topic)[0]).toMatchObject({ body: "Kept.", detail: "Line 12" }),
    );
  });

  it("keeps an unsent review when the cache is cleared, not when the machine is forgotten", async () => {
    const { topic } = await both();
    await write(topic, "Mine.");
    await machines.core.savedContent.clearEnvironment(STUDIO);
    await settle();
    expect(drafts(topic)).toHaveLength(1);
    machines.core.savedContent.forgetEnvironment(STUDIO);
    await eventually(() => expect(drafts(topic)).toHaveLength(0));
  });

  it("shows a comment on older changes at the end, and leaves it out of the review", async () => {
    const { topic } = await both();
    await write(topic, "Old news.");
    machines.dispose();
    const next = "b".repeat(40);
    detail = detailOf({ headSha: next } as Partial<SourceControlChangeRequestDetail>);
    activity = activityOf({ headSha: next } as Partial<ChangeRequestActivity>);
    machines = await start(machines.storage);
    machines.addMachine(STUDIO, "Mac Studio");
    machines.sync([], { projects: [APP] });
    const again = await both();
    await eventually(() => expect(drafts(again.topic)).toHaveLength(1));
    expect(comments(again.topic).at(-1)).toMatchObject({ place: "end", anchor: null });
  });
});

describe("changes", () => {
  it("posts a comment only when its form is sent", async () => {
    const topic = openDetail();
    await ready(topic);
    await act("openSheet", { kind: "comment", threadId: null });
    await eventually(() =>
      expect(topic.read().state.sheet).toMatchObject({
        title: "Comment",
        submitLabel: "Post",
        canSubmit: false,
      }),
    );
    await act("editSheet", { title: null, body: "Thanks" });
    await eventually(() => expect(topic.read().state.sheet?.canSubmit).toBe(true));
    expect(host.addChangeRequestComment).not.toHaveBeenCalled();
    await act("submitSheet", { title: null, body: "Thanks!" });
    await eventually(() => expect(message(topic)).toBe("Comment posted."));
    expect(topic.read().state.sheet).toBeNull();
    expect(host.addChangeRequestComment).toHaveBeenCalledExactlyOnceWith({
      cwd: "/work/app",
      reference: "7",
      body: "Thanks!",
    });
  });

  it("keeps the form and its text when the host refuses", async () => {
    host.addChangeRequestComment.mockRejectedValueOnce(new Error("The host said no."));
    const topic = openDetail();
    await ready(topic);
    await act("openSheet", { kind: "comment", threadId: null });
    await act("editSheet", { title: null, body: "Thanks" });
    await act("submitSheet", { title: null, body: "Thanks" });
    await eventually(() =>
      expect(topic.read().state.sheet).toMatchObject({
        error: "The host said no.",
        bodyText: "Thanks",
        canSubmit: true,
      }),
    );
  });

  it("brings a form back that was closed before the host refused it", async () => {
    let refuse = () => {};
    host.addChangeRequestComment.mockImplementationOnce(
      () => new Promise((_, reject) => (refuse = () => reject(new Error("The host said no.")))),
    );
    const topic = openDetail();
    await ready(topic);
    await act("openSheet", { kind: "comment", threadId: null });
    await act("submitSheet", { title: null, body: "Thanks" });
    await act("closeSheet");
    await eventually(() => expect(topic.read().state.sheet).toBeNull());
    refuse();
    await eventually(() =>
      expect(topic.read().state.sheet).toMatchObject({
        kind: "comment",
        error: "The host said no.",
        bodyText: "Thanks",
      }),
    );
    // Another form starts without the message of this one.
    await act("closeSheet");
    await act("openSheet", { kind: "edit", threadId: null });
    await eventually(() =>
      expect(topic.read().state.sheet).toMatchObject({ kind: "edit", error: null }),
    );
  });

  it("shows the form that is still being sent instead of an empty one", async () => {
    let refuse = () => {};
    host.addChangeRequestComment.mockImplementationOnce(
      () => new Promise((_, reject) => (refuse = () => reject(new Error("The host said no.")))),
    );
    const topic = openDetail();
    await ready(topic);
    await act("openSheet", { kind: "comment", threadId: null });
    await act("submitSheet", { title: null, body: "Thanks" });
    await act("closeSheet");
    await act("openSheet", { kind: "edit", threadId: null });
    await eventually(() =>
      expect(topic.read().state.sheet).toMatchObject({
        kind: "comment",
        bodyText: "Thanks",
        busy: true,
      }),
    );
    refuse();
    await eventually(() =>
      expect(topic.read().state.sheet).toMatchObject({
        kind: "comment",
        bodyText: "Thanks",
        error: "The host said no.",
        canSubmit: true,
      }),
    );
    await act("submitSheet", { title: null, body: "Thanks" });
    await eventually(() => expect(topic.read().state.sheet).toBeNull());
    expect(host.addChangeRequestComment).toHaveBeenCalledTimes(2);
  });

  it("replies to a review thread and resolves it", async () => {
    const topic = openDetail();
    await ready(topic);
    await act("openSheet", { kind: "reply", threadId: "t1" });
    await act("submitSheet", { title: null, body: "Good idea" });
    await eventually(() => expect(message(topic)).toBe("Reply posted."));
    expect(host.replyToReviewThread).toHaveBeenCalledExactlyOnceWith({
      cwd: "/work/app",
      reference: "7",
      threadId: "t1",
      body: "Good idea",
    });

    await ready(topic);
    activity = activityOf({ reviewThreads: [reviewThread({ isResolved: true })] });
    let answer = () => {};
    host.setReviewThreadResolved.mockImplementationOnce(
      () => new Promise((resolve) => (answer = () => resolve({}))),
    );
    await act("resolveThread", { threadId: "t1", resolved: true });
    // The row says so at once, and offers the way back once the host has answered.
    expect(threadIn(topic)).toMatchObject({
      resolved: "Resolved",
      resolve: { label: "Unresolve", enabled: false },
    });
    answer();
    await eventually(() => expect(message(topic)).toBe("Conversation resolved."));
    await eventually(() =>
      expect(threadIn(topic)).toMatchObject({
        resolved: "Resolved",
        resolve: { label: "Unresolve", resolves: false },
      }),
    );
  });

  it("shows a thread as open again when it could not be resolved, and says why", async () => {
    const topic = openDetail();
    await ready(topic);
    host.setReviewThreadResolved.mockRejectedValueOnce(new Error("The host said no."));
    await act("resolveThread", { threadId: "t1", resolved: true });
    await eventually(() => expect(message(topic)).toContain("The host said no."));
    expect(threadIn(topic)).toMatchObject({
      resolved: null,
      resolve: { label: "Resolve", resolves: true, enabled: true },
    });
  });

  it("takes back only the thread that was refused, and waits while it reads again", async () => {
    activity = activityOf({
      reviewThreads: [reviewThread({}), reviewThread({ id: "t2" })],
    });
    const topic = openDetail();
    await ready(topic);
    const state = () =>
      Object.fromEntries(
        topic
          .read()
          .lists.rows.flatMap((row) =>
            row.content.kind === "post"
              ? row.content.threads.map(({ id, resolved, resolve }) => [
                  id,
                  { resolved: resolved !== null, enabled: resolve?.enabled },
                ])
              : [],
          ),
      );
    // The host took the first one, and its answer is still being read.
    let read = () => {};
    host.getChangeRequestActivity.mockImplementationOnce(
      () => new Promise((resolve) => (read = () => resolve(activity))),
    );
    await act("resolveThread", { threadId: "t1", resolved: true });
    await eventually(() => expect(message(topic)).toBe("Conversation resolved."));
    await eventually(() =>
      expect(state()).toEqual({
        t1: { resolved: true, enabled: false },
        t2: { resolved: false, enabled: false },
      }),
    );
    await act("resolveThread", { threadId: "t2", resolved: true });
    expect(host.setReviewThreadResolved).toHaveBeenCalledOnce();
    expect(message(topic)).toBe("Conversation resolved.");
    read();
    await eventually(() => expect(state()["t2"]).toEqual({ resolved: false, enabled: true }));
    host.setReviewThreadResolved.mockRejectedValueOnce(new Error("The host said no."));
    await act("resolveThread", { threadId: "t2", resolved: true });
    await eventually(() => expect(message(topic)).toContain("The host said no."));
    expect(state()).toEqual({
      t1: { resolved: true, enabled: true },
      t2: { resolved: false, enabled: true },
    });
  });

  it("offers nothing on a thread the host keeps to others", async () => {
    activity = activityOf({
      reviewThreads: [reviewThread({ viewerCanReply: false, viewerCanResolve: false })],
    });
    const topic = openDetail();
    await ready(topic);
    expect(threadIn(topic)).toMatchObject({ replyLabel: null, resolve: null });
    await act("resolveThread", { threadId: "t1", resolved: true });
    expect(host.setReviewThreadResolved).not.toHaveBeenCalled();
  });

  it("asks before it approves, and sends the draft that was asked about", async () => {
    const topic = openDetail();
    await ready(topic);
    await eventually(() => expect(topic.read().state.bar?.approve?.enabled).toBe(true));
    await act("ask", { about: "approve" });
    await eventually(() =>
      expect(topic.read().state.confirmation).toMatchObject({
        title: "Approve #7?",
        confirm: "Approve",
        cancel: "Cancel",
      }),
    );
    expect(host.submitChangeRequestReview).not.toHaveBeenCalled();
    await act("cancelQuestion");
    await eventually(() => expect(topic.read().state.confirmation).toBeNull());
    expect(host.submitChangeRequestReview).not.toHaveBeenCalled();

    await act("ask", { about: "approve" });
    await eventually(() => expect(topic.read().state.confirmation).not.toBeNull());
    const { id } = topic.read().state.confirmation!;
    await act("confirm", { id: id - 1 });
    expect(host.submitChangeRequestReview).not.toHaveBeenCalled();
    await act("confirm", { id });
    await eventually(() => expect(message(topic)).toBe("Approved."));
    expect(host.submitChangeRequestReview).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ event: "approve", expectedHeadSha: HEAD }),
    );
  });

  it("keeps an unsent review for the next time the app opens", async () => {
    const topic = openDetail();
    await ready(topic);
    await act("openSheet", { kind: "review", threadId: null });
    await eventually(() => expect(topic.read().state.sheet?.title).toBe("Review"));
    await act("selectSheetOption", { id: "request_changes" });
    await act("editSheet", { title: null, body: "Please split this." });
    await eventually(() => expect(topic.read().state.sheet?.bodyText).toBe("Please split this."));
    await eventually(() =>
      expect([...machines.storage.values()].join()).toContain("Please split this."),
    );
    machines.dispose();

    machines = await start(machines.storage);
    machines.addMachine(STUDIO, "Mac Studio");
    machines.sync([], { projects: [APP] });
    const again = openDetail();
    await ready(again);
    await act("openSheet", { kind: "review", threadId: null });
    await eventually(() =>
      expect(again.read().state.sheet).toMatchObject({
        bodyText: "Please split this.",
        discardLabel: "Discard draft",
      }),
    );
    expect(again.read().state.sheet?.options.find((option) => option.selected)?.id).toBe(
      "request_changes",
    );
    await act("submitSheet", { title: null, body: "Please split this." });
    // The form stays while it asks.
    await answerQuestion(again, "Request changes on #7?");
    await eventually(() => expect(message(again)).toBe("Changes requested."));

    await ready(again);
    await act("openSheet", { kind: "review", threadId: null });
    await eventually(() => expect(again.read().state.sheet?.bodyText).toBe(""));
  });

  it("merges from its own form, with the method and branch choice shown there", async () => {
    const topic = openDetail();
    await ready(topic);
    expect(topic.read().state.bar?.merge?.menu.map((item) => item.id)).toContain("method:squash");
    await act("selectMergeOption", { id: "method:squash" });
    await act("openSheet", { kind: "merge", threadId: null });
    await eventually(() =>
      expect(topic.read().state.sheet).toMatchObject({
        title: "Merge",
        deleteBranch: { on: true },
        canSubmit: true,
      }),
    );
    expect(host.mergeChangeRequest).not.toHaveBeenCalled();
    await act("setDeleteBranch", { on: false });
    await act("submitSheet", { title: null, body: null });
    await eventually(() => expect(message(topic)).toBe("#7 merged."));
    expect(host.mergeChangeRequest).toHaveBeenCalledExactlyOnceWith({
      cwd: "/work/app",
      reference: "7",
      mergeMethod: "squash",
      deleteBranch: false,
      expectedHeadSha: HEAD,
    });
  });

  it("closes the merge form when the pull request was merged elsewhere", async () => {
    const topic = openDetail();
    await ready(topic);
    await act("openSheet", { kind: "merge", threadId: null });
    await eventually(() => expect(topic.read().state.sheet?.kind).toBe("merge"));
    detail = detailOf({ state: "merged" });
    await act("refresh");
    await eventually(() => expect(topic.read().state.sheet).toBeNull());
    expect(topic.read().state.bar).toBeNull();
  });

  it("asks before it updates the branch", async () => {
    detail = detailOf({ mergeStateStatus: "behind" });
    const topic = openDetail();
    await ready(topic);
    await eventually(() => expect(topic.read().state.bar?.merge?.label).toBe("Update branch"));
    await act("openSheet", { kind: "merge", threadId: null });
    await eventually(() =>
      expect(topic.read().state.confirmation?.title).toBe("Update the branch?"),
    );
    expect(host.updateChangeRequest).not.toHaveBeenCalled();
    await act("confirm", { id: topic.read().state.confirmation!.id });
    await eventually(() => expect(message(topic)).toBe("Branch updated."));
    expect(host.updateChangeRequest).toHaveBeenCalledExactlyOnceWith({
      cwd: "/work/app",
      reference: "7",
      action: { kind: "update-branch", method: "merge", expectedHeadSha: HEAD },
    });
  });

  it("runs the failed jobs of a finished run again", async () => {
    detail = detailOf({
      checkRollup: [check("Lint", "SUCCESS"), check("Test", "FAILURE")],
    } as Partial<SourceControlChangeRequestDetail>);
    const topic = openDetail({ tab: "checks" });
    await ready(topic);
    expect(topic.read().state.rerun).toEqual({ label: "Re-run failed jobs", enabled: true });
    await act("rerunFailedChecks");
    await eventually(() => expect(message(topic)).toBe("Re-run requested for the failed jobs."));
    expect(host.rerunWorkflow).toHaveBeenCalledExactlyOnceWith({
      cwd: "/work/app",
      runId: "77",
      target: "failed-jobs",
    });
  });

  it("offers the failed jobs again when the host refuses to run them, and says why", async () => {
    detail = detailOf({
      checkRollup: [check("Lint", "SUCCESS"), check("Test", "FAILURE")],
    } as Partial<SourceControlChangeRequestDetail>);
    const topic = openDetail({ tab: "checks" });
    await ready(topic);
    host.rerunWorkflow.mockRejectedValueOnce(new Error("The host said no."));
    await act("rerunFailedChecks");
    await eventually(() => expect(message(topic)).toContain("The host said no."));
    expect(topic.read().state.rerun).toEqual({ label: "Re-run failed jobs", enabled: true });
  });

  it("reads the checks again when only some of the runs could be restarted", async () => {
    detail = detailOf({
      checkRollup: [
        check("Test", "FAILURE"),
        { ...check("Deploy", "FAILURE"), url: "https://github.com/acme/app/actions/runs/78/job/2" },
      ],
    } as Partial<SourceControlChangeRequestDetail>);
    const topic = openDetail({ tab: "checks" });
    await ready(topic);
    host.rerunWorkflow
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error("The host said no."));
    const before = host.getChangeRequestDetail.mock.calls.length;
    await act("rerunFailedChecks");
    await eventually(() => expect(message(topic)).toContain("The host said no."));
    expect(host.rerunWorkflow).toHaveBeenCalledTimes(2);
    await eventually(() =>
      expect(host.getChangeRequestDetail.mock.calls.length).toBeGreaterThan(before),
    );
  });

  it("changes labels from what the picker opened with", async () => {
    const topic = openDetail();
    await ready(topic);
    await act("openSheet", { kind: "labels", threadId: null });
    await eventually(() =>
      expect(topic.read().lists.picker).toEqual([
        { id: "bug", title: "bug", detail: null, color: "#d73a4a", selected: false },
      ]),
    );
    await act("searchPicker", { query: "zzz" });
    await eventually(() =>
      expect(topic.read().state.sheet?.search?.message).toBe("Nothing matches the search."),
    );
    await act("searchPicker", { query: "" });
    await act("togglePicked", { id: "bug" });
    await eventually(() => expect(topic.read().state.sheet?.canSubmit).toBe(true));
    await act("submitSheet", { title: null, body: null });
    await eventually(() => expect(message(topic)).toBe("Labels updated."));
    expect(host.updateChangeRequest).toHaveBeenCalledExactlyOnceWith({
      cwd: "/work/app",
      reference: "7",
      action: { kind: "labels", add: ["bug"], remove: [] },
    });
  });

  it("shows the title it was given", async () => {
    const topic = openDetail();
    await ready(topic);
    await act("openSheet", { kind: "edit", threadId: null });
    await eventually(() => expect(topic.read().state.sheet?.titleText).toBeTruthy());
    detail = detailOf({ title: "Renamed on the phone" });
    await act("submitSheet", { title: "Renamed on the phone", body: null });
    await eventually(() => expect(message(topic)).toBe("Saved."));
    await eventually(() => expect(topic.read().state.header?.title).toBe("Renamed on the phone"));
  });

  it("completes people and references", async () => {
    const topic = openDetail();
    await ready(topic);
    await act("openSheet", { kind: "comment", threadId: null });
    const people = await act("complete", { text: "Hi @car", cursor: 7 });
    expect(people).toMatchObject({
      value: { suggestions: [{ id: "@carol", text: "Hi @carol ", cursor: 10 }] },
    });
    const references = await act("complete", { text: "See #41", cursor: 7 });
    expect(references).toMatchObject({
      value: { suggestions: [{ id: "#41", text: "See #41 " }] },
    });
    expect(await act("complete", { text: "plain", cursor: 5 })).toMatchObject({
      value: { suggestions: [] },
    });
  });

  it("offers nothing to send while the machine is away", async () => {
    const topic = openDetail();
    await ready(topic);
    machines.goOffline(STUDIO);
    await eventually(() =>
      expect(topic.read().state.notice?.text).toContain("Mac Studio is offline."),
    );
    expect(topic.read().state).toMatchObject({ commentPrompt: null });
    expect(topic.read().state.header?.title).toBe("Change 7");
    expect(topic.read().state.bar?.merge?.enabled).toBe(false);
    await act("resolveThread", { threadId: "t1", resolved: true });
    expect(host.setReviewThreadResolved).not.toHaveBeenCalled();
  });
});
