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
import { eventually, settle } from "../../../test/support/eventually.ts";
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

const start = (storage?: Map<string, string>) =>
  startMachinesHost(pullRequestsContract, pullRequestsFeature, {
    storage,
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

beforeEach(async () => {
  vi.clearAllMocks();
  detail = detailOf();
  activity = activityOf();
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
      expect(topic.read().state.filesNote).toBe(
        "Reading the changes is not in this app yet. Open them on GitHub.",
      ),
    );
    expect(topic.read().lists.rows[0]?.content).toMatchObject({ kind: "file", name: "list.ts" });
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

  it("offers no change over one commit", async () => {
    const topic = openDetail({ tab: "files", commit: "d".repeat(40) });
    await eventually(() => expect(topic.read().state.header).not.toBeNull());
    await eventually(() => expect(topic.read().state.filesNote).toContain("commit dddddddd"));
    expect(topic.read().state).toMatchObject({ bar: null, message: null });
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
