import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import { useLocalTasksStore } from "@ryco/client-runtime/state/tasks";
import type { EnvironmentId } from "@ryco/contracts";
import * as Option from "effect/Option";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import {
  LAPTOP,
  minutesAgo,
  NOW,
  project,
  startMachinesHost,
  STUDIO,
  thread,
} from "../../../test/support/chatsHost.ts";
import { settle } from "../../../test/support/eventually.ts";
import { createFakeTaskNode, localTask } from "../../../test/support/fakeTaskNode.ts";
import { searchContract } from "./contract.ts";
import { searchFeature } from "./feature.ts";

type Host = Awaited<ReturnType<typeof boot>>;
type Ask = (typeof searchContract)["commands"]["ask"]["payload"]["Type"];

let host: Host;

const pullRequest = (number: number, title: string) => ({
  provider: "github",
  number,
  title,
  url: `https://github.com/acme/ryco/pull/${number}`,
  baseRefName: "main",
  headRefName: `feature-${number}`,
  state: "open",
  updatedAt: Option.none(),
});
const REPOSITORY = {
  repositoryIdentity: {
    canonicalKey: "github.com/acme/ryco",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "https://github.com/acme/ryco.git",
    },
    rootPath: "/work/ryco",
    provider: "github",
    owner: "acme",
    name: "ryco",
  },
};

const searchThreadMessages = vi.fn(async (_input: object): Promise<ReadonlyArray<object>> => []);
const listChangeRequests = vi.fn(async (_input: object) => [
  pullRequest(7, "Fix the login loop"),
  pullRequest(8, "Something else"),
]);
const involved = {
  entries: [
    {
      changeRequest: pullRequest(9, "Login on the watch"),
      repositoryKey: "github.com/acme/ryco",
      repositoryLabel: "acme/ryco",
      involvements: ["authored"],
    },
  ],
  skippedCwds: [],
  sources: [
    {
      scope: "host",
      name: "github.com",
      provider: "github",
      status: "ok",
      truncated: false,
      viewerLogin: "alice",
    },
  ],
  truncated: false,
};
const listInvolvedChangeRequests = vi.fn(async (_input: object): Promise<object> => involved);
const tasks = createFakeTaskNode([
  localTask("t1", { title: "Write the login guide", projectId: "ryco" }),
  localTask("t2", { title: "Water the plants" }),
]);

const boot = () =>
  startMachinesHost(searchContract, searchFeature, {
    start: (core) => core.tasks.start(),
    api: {
      orchestration: { searchThreadMessages },
      vcs: {
        onStatus: (_input: object, listener: (status: object) => void) => {
          listener({
            sourceControlProvider: {
              kind: "github",
              name: "GitHub",
              baseUrl: "https://github.com",
            },
          });
          return () => undefined;
        },
      },
      sourceControl: { listChangeRequests, listInvolvedChangeRequests },
      server: tasks.server,
    },
  });

const pair = (environmentId: EnvironmentId, label: string) =>
  host.addMachine(environmentId, label, "owner", (config) => ({
    ...config,
    environment: {
      ...config.environment,
      capabilities: {
        ...config.environment.capabilities,
        localTasks: true,
        crossRepositoryChangeRequests: true,
      },
    },
  }));

const ask = (text: string, more: Partial<Ask> = {}) =>
  host.run("ask", { text, filter: "everything", repositories: "selected", ...more });

function open() {
  const screen = host.open("screen", {});
  const state = () => screen.read().state;
  return {
    close: screen.close,
    state,
    titles: () =>
      Object.fromEntries(
        state().sections.map((section) => [
          section.scope,
          section.results.map((result) => result.title),
        ]),
      ),
    /** The answer once nothing is asked any more. */
    settled: () =>
      host.until(() => {
        const now = state();
        expect(now.query).not.toBeNull();
        expect(now.empty?.kind).not.toBe("searching");
        expect(now.sections.filter((section) => section.loading)).toEqual([]);
        return now;
      }),
  };
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  vi.resetAllMocks();
  useLocalTasksStore.setState(useLocalTasksStore.getInitialState(), true);
  host = await boot();
  pair(STUDIO, "Mac Studio");
  host.sync(
    [
      thread("a", { title: "Fix the login screen" }),
      thread("b", { title: "Plan the release" }),
      thread("c", { title: "An old login chat", archivedAt: minutesAgo(3) }),
    ],
    { projects: [project("ryco", "ryco", REPOSITORY)] },
  );
  await host.run("setFocused", { focused: true });
});
afterEach(() => {
  host.dispose();
  vi.useRealTimers();
});

it("asks no machine and no host until something is searched", async () => {
  const screen = open();
  await host.until(() => expect(screen.state().empty).toMatchObject({ kind: "copy" }));
  expect(screen.state()).toMatchObject({
    query: null,
    sections: [],
    empty: { copy: { title: "Search Ryco" } },
    fieldLabel: "Search chats, messages, pull requests and tasks",
  });
  expect(screen.state().scopes.map((scope) => scope.label)).toEqual([
    "Everything",
    "Chats",
    "Messages",
    "PRs",
    "Tasks",
  ]);
  await ask("   ");
  await settle();
  expect(tasks.server.listLocalTasks).not.toHaveBeenCalled();
  expect(listChangeRequests).not.toHaveBeenCalled();
  expect(searchThreadMessages).not.toHaveBeenCalled();
});

it("finds chats, messages, pull requests and tasks, and says where each leads", async () => {
  searchThreadMessages.mockResolvedValue([
    {
      threadId: "b",
      messageId: "m1",
      snippet: "the login must work first",
      timestamp: minutesAgo(9),
    },
  ]);
  const screen = open();
  await ask("login");
  await screen.settled();
  await host.until(() =>
    expect(screen.titles()).toEqual({
      chats: ["Fix the login screen"],
      messages: ["Plan the release"],
      pullRequests: ["Fix the login loop"],
      tasks: ["Write the login guide"],
    }),
  );
  expect(searchThreadMessages).toHaveBeenCalledWith({ query: "login", limit: 20 });
  const results = screen.state().sections.flatMap((section) => section.results);
  expect(results).toMatchObject([
    {
      symbol: "bubble.left",
      detail: "ryco · Idle",
      target: { kind: "chat", environmentId: STUDIO, threadId: "a", messageId: null },
    },
    {
      symbol: "text.bubble",
      snippet: "“the login must work first”",
      target: { kind: "chat", threadId: "b", messageId: "m1" },
    },
    {
      detail: "acme/ryco · open",
      trailing: "#7",
      target: { kind: "pull-request", environmentId: STUDIO, projectId: "ryco", number: "7" },
    },
    { detail: "ryco", target: { kind: "task", environmentId: STUDIO, taskId: "t1" } },
  ]);
});

it("searches one scope alone, and offers the rest of a trimmed one", async () => {
  host.sync([1, 2, 3, 4, 5].map((index) => thread(`l${index}`, { title: `Login ${index}` })));
  const screen = open();
  await ask("login");
  await host.until(() =>
    expect(screen.state().sections[0]).toMatchObject({
      scope: "chats",
      showAllLabel: "Show all 5",
    }),
  );
  expect(screen.titles().chats).toHaveLength(3);
  searchThreadMessages.mockClear();
  await ask("login", { filter: "chats" });
  await host.until(() => expect(screen.titles()).toEqual({ chats: expect.any(Array) }));
  expect(screen.titles().chats).toHaveLength(5);
  await ask("nowhere", { filter: "chats" });
  await host.until(() =>
    expect(screen.state().empty).toEqual({
      kind: "copy",
      copy: { title: "No results", detail: "Nothing matches “nowhere” in Chats." },
    }),
  );
  expect(searchThreadMessages).not.toHaveBeenCalled();
});

it("shows each machine's messages as they come and does not wait for a silent one", async () => {
  let answer: (results: ReadonlyArray<object>) => void = () => undefined;
  pair(LAPTOP, "Laptop");
  host.sync([thread("d", { title: "On the laptop" })], { environmentId: LAPTOP });
  // The machines are asked by name: the laptop first.
  searchThreadMessages
    .mockResolvedValueOnce([
      { threadId: "d", messageId: "m1", snippet: "banana", timestamp: minutesAgo(1) },
    ])
    .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  const screen = open();
  await ask("banana", { filter: "messages" });
  await host.until(() =>
    expect(screen.state().sections).toMatchObject([{ loading: true, results: [{}] }]),
  );
  answer([{ threadId: "a", messageId: "m2", snippet: "a banana", timestamp: minutesAgo(2) }]);
  await host.until(() =>
    expect(screen.state().sections).toMatchObject([{ loading: false, results: [{}, {}] }]),
  );
  // What was found stays while the same text is refined, and not under another one.
  searchThreadMessages.mockReturnValue(new Promise(() => undefined));
  await ask("banan", { filter: "messages" });
  await host.until(() => expect(screen.state().query).toBe("banan"));
  expect(screen.titles().messages).toHaveLength(2);
  await ask("cherry", { filter: "messages" });
  await host.until(() => expect(screen.state().empty).toMatchObject({ kind: "searching" }));
});

it("says that the machine of the pull requests is offline", async () => {
  host.goOffline(STUDIO);
  const screen = open();
  await ask("login", { filter: "pullRequests" });
  await host.until(() =>
    expect(screen.state().notice).toEqual({ text: "Mac Studio is offline.", actionLabel: null }),
  );
  expect(screen.state().empty).toMatchObject({
    copy: { title: "No matches in available results" },
  });
});

it("searches the pull requests of every repository while its results are in front", async () => {
  const screen = open();
  await ask("login", { filter: "pullRequests", repositories: "all" });
  await screen.settled();
  await host.until(() => expect(screen.titles()).toEqual({ pullRequests: ["Login on the watch"] }));
  expect(screen.state().sections[0]?.results[0]).toMatchObject({
    detail: "acme/ryco · @alice · Mac Studio · open",
    target: { kind: "pull-request", number: "9" },
  });
  expect(screen.state().notice).toEqual({
    text: "Pull requests you wrote or were asked to review on connected machines.",
    actionLabel: "Refresh",
  });
  const before = listInvolvedChangeRequests.mock.calls.length;
  await host.run("refresh");
  await host.until(() =>
    expect(listInvolvedChangeRequests.mock.calls.length).toBeGreaterThan(before),
  );
});

it("takes a woken chat as seen once it is opened from here", async () => {
  const wokeAt = minutesAgo(1);
  host.sync([
    thread("a", { title: "Fix the login screen", snoozedAt: minutesAgo(60), snoozedUntil: wokeAt }),
  ]);
  const screen = open();
  await ask("login", { filter: "chats" });
  await host.until(() => expect(screen.titles().chats).toHaveLength(1));
  await host.run("opened", { resultId: screen.state().sections[0]?.results[0]?.id });
  expect(host.core.wokeSeen.read()).toEqual({ [`${STUDIO}:a`]: expect.any(String) });
});

it("lets go of the machines when the screen closes", async () => {
  const screen = open();
  await ask("login");
  await screen.settled();
  screen.close();
  await settle();
  const calls = searchThreadMessages.mock.calls.length;
  await ask("logout");
  await settle();
  expect(searchThreadMessages.mock.calls.length).toBe(calls);
});

it("switches the open search and its spoken results without another request", async () => {
  const screen = open();
  searchThreadMessages.mockResolvedValue([
    {
      threadId: "b",
      messageId: "m1",
      snippet: "the login must work first",
      timestamp: minutesAgo(9),
    },
  ]);
  await ask("login");
  await screen.settled();
  await host.until(() => expect(screen.titles().messages).toEqual(["Plan the release"]));
  const reads = searchThreadMessages.mock.calls.length;
  try {
    await i18n.select(resolveLocaleSelection("de", ["de-DE"]));
    await host.until(() => expect(screen.state().placeholder).toBe("Suchen"));
    expect(screen.state().scopes.map(({ label }) => label)).toEqual([
      "Alles",
      "Chats",
      "Nachrichten",
      "PRs",
      "Aufgaben",
    ]);
    expect(screen.state().sections).toMatchObject([
      { title: "Chats", results: [{ detail: "ryco · Inaktiv" }] },
      {
        title: "In Nachrichten",
        results: [
          {
            snippet: "„the login must work first“",
            accessibilityLabel: expect.stringContaining("Nachricht: the login must work first"),
            target: { messageId: "m1", threadId: "b" },
          },
        ],
      },
      { title: "Pull Requests" },
      {
        title: "Aufgaben",
        results: [
          { accessibilityLabel: expect.stringContaining("Aufgabe, Write the login guide") },
        ],
      },
    ]);
    expect(searchThreadMessages).toHaveBeenCalledTimes(reads);
    await ask("nichts", { filter: "tasks" });
    await host.until(() =>
      expect(screen.state().empty).toMatchObject({
        copy: { title: "Keine Treffer", detail: "Keine Treffer für „nichts“ in „Aufgaben“." },
      }),
    );
  } finally {
    await i18n.select(resolveLocaleSelection("en", []));
  }
});
