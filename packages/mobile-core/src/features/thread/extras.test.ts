import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  activity,
  at,
  HERE,
  message,
  session,
  startThreadHost,
  THREAD,
  turn,
} from "../../../test/support/threadHost.ts";

type Host = ReturnType<typeof startThreadHost>;
let host: Host;

beforeEach(() => {
  host = startThreadHost();
});
afterEach(() => {
  expect(host.logged).toEqual([]);
  host.dispose();
  vi.restoreAllMocks();
});

const said = (id: string, role: string, text: string, second: number) =>
  message(id, role, text, { createdAt: at(second), updatedAt: at(second) });

describe("find in chat", () => {
  beforeEach(() => {
    host.sync({
      latestTurn: turn("completed"),
      messages: [
        said("a", "user", "Where is the Cache?", 1),
        said("b", "assistant", "In the cache folder.", 2),
        said("c", "assistant", "Nothing here.", 3),
        said("d", "user", "Clear the cache", 4),
      ],
    });
  });

  it("starts at the newest match and steps around", async () => {
    const find = host.open("find");
    expect(find.read().state).toEqual({
      statusLabel: "",
      canStep: false,
      messageId: null,
      pattern: null,
    });
    // One character is only looked for in what is loaded.
    await host.run("find", { query: "c" });
    await host.run("find", { query: "cache?" });
    expect(find.read().state).toMatchObject({ messageId: "a", pattern: "cache\\?" });
    await host.run("find", { query: "cache" });
    // It stays where it is while that still matches.
    expect(find.read().state).toMatchObject({ statusLabel: "1 of 3", messageId: "a" });
    await host.run("findStep", { direction: "older" });
    expect(find.read().state).toMatchObject({ statusLabel: "3 of 3", messageId: "d" });
    await host.run("findStep", { direction: "older" });
    expect(find.read().state).toMatchObject({ statusLabel: "2 of 3", messageId: "b" });
    find.close();
  });

  it("adds what the machine finds in messages that are not loaded", async () => {
    host.machine.orchestration.searchThreadMessages.mockResolvedValue([
      { threadId: THREAD, messageId: "old", snippet: "", timestamp: at(0) },
      { threadId: THREAD, messageId: "b", snippet: "", timestamp: at(2) },
      { threadId: "another", messageId: "x", snippet: "", timestamp: at(2) },
    ]);
    const find = host.open("find");
    await host.run("find", { query: "folder" });
    expect(find.read().state).toMatchObject({ statusLabel: "1 of 1", messageId: "b" });
    await vi.waitFor(() =>
      expect(find.read().state).toMatchObject({ statusLabel: "2 of 2", messageId: "b" }),
    );
    expect(host.machine.orchestration.searchThreadMessages).toHaveBeenCalledOnce();
    find.close();
  });

  it("forgets the search with the bar", async () => {
    const first = host.open("find");
    await host.run("find", { query: "c" });
    first.close();
    expect(host.open("find").read().state.statusLabel).toBe("");
    await host.run("findStep", { direction: "older" });
  });
});

describe("agents", () => {
  it("lists the subagents a step started and offers them in the header", () => {
    host.sync({
      latestTurn: turn("running"),
      session: session("running"),
      messages: [said("a", "user", "Look into it", 1)],
      activities: [
        activity("t1", "task.started", {
          taskId: "task-1",
          agentKind: "agent",
          title: "Read the logs",
        }),
      ],
    });
    const agents = host.open("agents").read();
    expect(agents.lists.agents).toHaveLength(1);
    expect(agents.lists.agents[0]).toMatchObject({ threadId: null, tone: "working" });
    expect(agents.state.sections[0]).toMatchObject({ title: "Subagents" });
    expect(host.open("header").read().state).toMatchObject({
      agents: { label: "1 agent active", live: true },
      parent: null,
    });
  });

  it("offers no agents where there are none", () => {
    expect(host.open("agents").read().lists.agents).toEqual([]);
    expect(host.open("header").read().state.agents).toBeNull();
  });
});

const PAGE = {
  type: "file",
  id: "page",
  name: "report.html",
  mimeType: "text/html",
  sizeBytes: 11,
  htmlRender: { title: "Report", height: 300 },
};

describe("artifacts", () => {
  const publish = () =>
    host.sync({
      latestTurn: turn("completed"),
      messages: [
        message("mine", "user", "Here", { attachments: [{ ...PAGE, id: "own" }] }),
        message("reply", "assistant", "Done", { attachments: [PAGE] }),
      ],
    });

  it("lists what the agent published and not what the reader sent", () => {
    publish();
    expect(host.open("artifacts").read()).toMatchObject({
      state: { older: { available: false, loading: false } },
      lists: { artifacts: [{ id: "reply:page", title: "Report", detail: "Page · 11 B" }] },
    });
  });

  it("shows a page inside a frame of its own", async () => {
    publish();
    host.machine.chatAttachments.readChunk.mockResolvedValue({
      dataBase64: btoa('<p>"Hi"</p>'),
      offset: 0,
      nextOffset: null,
      totalBytes: 11,
    });
    const answered = await host.run("readPage", {
      messageId: "reply",
      attachmentId: "page",
      dark: true,
    });
    expect(JSON.stringify(answered)).toContain("allow-scripts allow-forms");
    expect(JSON.stringify(answered)).toContain("&lt;p&gt;&quot;Hi&quot;&lt;/p&gt;");
  });

  it("opens only the web addresses a page asks for", async () => {
    const ask = async (url: string) =>
      host.run("pageLink", {
        message: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ui/open-link", params: { url } }),
      });
    expect(await ask("https://example.com/a")).toMatchObject({
      value: { url: "https://example.com/a" },
    });
    expect(await ask("ryco://pair")).toMatchObject({ value: { url: null } });
    expect(await host.run("pageLink", { message: "nonsense" })).toMatchObject({
      value: { url: null },
    });
  });
});

describe("forking", () => {
  const forkable = () => {
    host.setConfig((config) => ({
      ...config,
      environment: {
        ...config.environment,
        capabilities: { ...config.environment.capabilities, threadFork: true },
      },
    }));
    host.sync({
      latestTurn: turn("completed", { assistantMessageId: "reply" }),
      messages: [said("ask", "user", "Do it", 1), said("reply", "assistant", "Done it", 2)],
    });
  };

  it("is offered on a finished reply of a machine that can", () => {
    const rows = () =>
      host
        .open("timeline")
        .read()
        .lists.rows.map((row) => row.message?.forkMessageId);
    host.sync({
      latestTurn: turn("completed", { assistantMessageId: "reply" }),
      messages: [said("ask", "user", "Do it", 1), said("reply", "assistant", "Done it", 2)],
    });
    expect(rows()).toEqual([null, null]);
    forkable();
    expect(rows()).toEqual([null, "reply"]);
    expect(host.open("header").read().state.forkMessageId).toBe("reply");
  });

  it("forks at the reply and says why it did not", async () => {
    host.machine.threads.fork.mockRejectedValue(new Error("No room."));
    host.machine.vcs.refreshStatus.mockReturnValue(new Promise(() => undefined));
    forkable();
    const form = host.open("fork", { messageId: "reply" });
    expect(form.read().state).toMatchObject({
      sourceTitle: "Fix the build",
      excerpt: "Done it",
      canSubmit: true,
      forkedThreadId: null,
    });
    expect(form.read().state.destinations.find(({ selected }) => selected)?.id).toBe(
      "current-checkout",
    );
    await host.run("submitFork", { messageId: "reply", name: "Try again" });
    await vi.waitFor(() => expect(form.read().state.notice).not.toBeNull());
    expect(host.machine.threads.fork).toHaveBeenCalledWith(
      expect.objectContaining({ sourceThreadId: HERE.threadId, sourceMessageId: "reply" }),
    );
    form.close();
  });
});
