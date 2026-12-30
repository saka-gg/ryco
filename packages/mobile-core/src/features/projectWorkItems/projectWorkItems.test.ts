import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import type { WorkItemDetail, WorkItemSummary } from "@ryco/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { startMachinesHost, STUDIO } from "../../../test/support/chatsHost.ts";
import { projectWorkItemsContract } from "./contract.ts";
import { projectWorkItemsFeature } from "./feature.ts";

const ref = { environmentId: STUDIO, projectId: "ryco", attempt: 0 };
const tab = { ...ref, state: "open", query: "", searchAll: false } as const;
const item = { ...ref, key: "APP-1" };
const at = DateTime.makeUnsafe("2026-11-01T10:00:00Z");
const summary: WorkItemSummary = {
  provider: "jira",
  key: item.key,
  title: "Phone login",
  url: "https://example.org/browse/APP-1",
  state: "in_progress",
  issueType: "Bug",
  assignee: null,
  updatedAt: Option.some(at),
};
const detail: WorkItemDetail = {
  ...summary,
  description: "Description",
  truncated: true,
  comments: [{ id: "first", author: "A", body: "First comment", createdAt: at }],
  transitions: [{ id: "42", name: "Close", toState: "done", toStateName: "Resolved" }],
  linkedChangeRequests: [
    {
      provider: "github",
      number: 12,
      title: "Fix",
      url: "https://example.org/changes/12",
      state: "merged",
    },
  ],
  activity: [],
  editableFields: [],
};
const getProjectLink = vi.fn();
const list = vi.fn();
const search = vi.fn();
const get = vi.fn();
const addComment = vi.fn();
const transition = vi.fn();

let host: Awaited<ReturnType<typeof startMachinesHost<typeof projectWorkItemsContract>>>;
beforeEach(async () => {
  getProjectLink
    .mockReset()
    .mockResolvedValue({ jiraConnectionId: "jira", jiraProjectKeys: ["APP"] });
  list.mockReset().mockResolvedValue([summary]);
  search.mockReset().mockResolvedValue([]);
  get.mockReset().mockResolvedValue(detail);
  addComment.mockReset().mockResolvedValue(detail);
  transition.mockReset().mockResolvedValue(detail);
  host = await startMachinesHost(projectWorkItemsContract, projectWorkItemsFeature, {
    api: {
      atlassian: { getProjectLink },
      workItems: { list, search, get, addComment, transition },
    },
  });
  host.addMachine(STUDIO, "Studio", "owner", (config) => ({
    ...config,
    environment: {
      ...config.environment,
      capabilities: {
        ...config.environment.capabilities,
        localTasks: true,
        localTaskIssueCreation: true,
      },
    },
  }));
  host.sync([]);
});
afterEach(async () => {
  host.dispose();
  await i18n.select(resolveLocaleSelection("en", []));
  expect(host.logged).toEqual([]);
});

describe("the Jira tab", () => {
  it("does not read or search work items until the project has a Jira link", async () => {
    getProjectLink.mockResolvedValueOnce(null);
    const page = host.open("list", { ...tab, query: "search", searchAll: true });
    await host.until(() => expect(page.read().state.empty?.title).toBe("No Jira project linked"));
    expect(list).not.toHaveBeenCalled();
    expect(search).not.toHaveBeenCalled();
    page.close();
    const retry = host.open("list", { ...tab, attempt: 1 });
    await host.until(() => expect(retry.read().state.linked).toBe(true));
    expect(list).toHaveBeenCalledWith({ projectId: "ryco", state: "open", limit: 100 });
  });

  it("filters locally, offers expansion, folds in newer rows and warns about unmatched states", async () => {
    const page = host.open("list", { ...tab, query: "bug" });
    await host.until(() => expect(page.read().state.searchAll).toBe("Search all results"));
    expect(page.read().lists.rows).toMatchObject([{ id: "APP-1", stateLabel: "In progress" }]);
    expect(search).not.toHaveBeenCalled();
    page.close();
    search.mockResolvedValueOnce([
      { ...summary, key: "app-1", title: "Updated" },
      { ...summary, key: "APP-2", state: "done" },
    ]);
    const expanded = host.open("list", { ...tab, query: " bug ", searchAll: true });
    await host.until(() => expect(expanded.read().state.notice).toContain("other states"));
    expect(expanded.read().lists.rows.map((row) => row.title)).toEqual(["Updated"]);
    expect(search).toHaveBeenCalledWith({
      projectId: "ryco",
      state: "open",
      query: "bug",
      limit: 50,
    });
    expect(list).toHaveBeenCalledTimes(1);
    expect(getProjectLink).toHaveBeenCalledTimes(1);
  });

  it("drops an abandoned search and searches automatically only when local results are empty", async () => {
    const abandoned = host.open("list", { ...tab, query: "billing" });
    abandoned.close();
    search.mockResolvedValueOnce([{ ...summary, key: "APP-3", title: "Feature" }]);
    const page = host.open("list", { ...tab, query: "feature" });
    await host.until(() => expect(page.read().lists.rows[0]?.id).toBe("APP-3"));
    expect(search).toHaveBeenCalledExactlyOnceWith({
      projectId: "ryco",
      state: "open",
      query: "feature",
      limit: 50,
    });
  });

  it("retains local matches if the wider search fails", async () => {
    search.mockRejectedValueOnce(new Error("server unavailable"));
    const page = host.open("list", { ...tab, query: "login", searchAll: true });
    await host.until(() => expect(page.read().state.problem).toContain("Couldn’t search Jira"));
    expect(page.read().lists.rows[0]?.id).toBe("APP-1");
  });

  it("shares an in-flight list without sending a dismissed search to the host", async () => {
    const started = Promise.withResolvers<void>();
    const delayed = Promise.withResolvers<WorkItemSummary[]>();
    list.mockImplementationOnce(() => {
      started.resolve();
      return delayed.promise;
    });
    const dismissed = host.open("list", { ...tab, query: "billing", searchAll: true });
    await started.promise;
    dismissed.close();
    const current = host.open("list", tab);
    delayed.resolve([summary]);
    await host.until(() => expect(current.read().lists.rows[0]?.id).toBe("APP-1"));
    expect(list).toHaveBeenCalledOnce();
    expect(search).not.toHaveBeenCalled();
  });
});

async function openDetail() {
  const page = host.open("detail", item);
  await host.until(() => expect(page.read().state.revision).toBeTruthy());
  return page;
}

describe("a Jira work item", () => {
  it("reads full content and localizes fields, linked changes and comments without another RPC", async () => {
    const page = await openDetail();
    expect(get).toHaveBeenCalledWith({ projectId: "ryco", key: item.key, fullContent: true });
    expect(page.read().lists.rows.map((row) => row.content.kind)).toEqual([
      "description",
      "section",
      "linked",
      "section",
      "comment",
      "note",
    ]);
    expect(page.read().state.transitions[0]).toMatchObject({ id: "42", label: "Close → Resolved" });
    await i18n.select(resolveLocaleSelection("de", []));
    await host.until(() => expect(page.read().state.comment).toBe("Kommentieren"));
    expect(page.read().state.header).toMatchObject({
      stateLabel: "In Bearbeitung",
      fields: [{ label: "Typ" }, { value: "Nicht zugewiesen" }],
    });
    expect(page.read().lists.rows[2]?.content).toMatchObject({ status: "Zusammengeführt" });
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("refuses invalid keys and ignores nonweb links", async () => {
    const invalid = host.open("detail", { ...item, key: "not a key" });
    expect(invalid.read().state.problem).toContain("does not name");
    expect(get).not.toHaveBeenCalled();
    invalid.close();
    get.mockResolvedValueOnce({
      ...detail,
      url: "tel:123",
      linkedChangeRequests: [{ ...detail.linkedChangeRequests[0], url: "ryco://other" }],
    });
    const page = await openDetail();
    expect(page.read().state.header?.url).toBeNull();
    expect(page.read().state.task).toBeNull();
    expect(page.read().lists.rows[2]?.content).toMatchObject({ url: null });
  });

  it("does not show the wrong work item when a provider returns a different key", async () => {
    get.mockResolvedValueOnce({ ...detail, key: "APP-2" });
    const page = host.open("detail", item);
    await host.until(() => expect(page.read().state.problem).toBeTruthy());
    expect(page.read().state).toMatchObject({
      header: null,
      revision: null,
      task: null,
      comment: null,
      transitions: [],
    });
    expect(page.read().lists.rows).toEqual([]);
  });

  it("links a task to the viewed Jira site and key only", async () => {
    const writer = host.core.tasks.runtime.mobileLocalTaskWriter(STUDIO);
    const create = vi.spyOn(writer, "create").mockResolvedValue(null);
    const page = await openDetail();
    const { revision, task } = page.read().state;
    expect(task).toBe("Add to Tasks");
    expect((await host.run("addTask", { ...item, revision, key: "APP-2" })).error?.code).toBe(
      "failed",
    );
    expect((await host.run("addTask", { ...item, revision })).error).toBeUndefined();
    expect(create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        projectId: "ryco",
        title: "APP-1 Phone login",
        notes: detail.description,
        ensureIssue: expect.objectContaining({
          kind: "workItem",
          provider: "jira",
          key: item.key,
          url: detail.url,
        }),
      }),
    );
  });

  it("checks the key and nonempty body, sends a single comment, and retires the old revision", async () => {
    const page = await openDetail();
    const edit = { ...item, revision: page.read().state.revision, body: "Update  \n" };
    expect((await host.run("comment", { ...edit, key: "APP-2" })).error?.code).toBe("failed");
    expect((await host.run("comment", { ...edit, body: " \n" })).error?.code).toBe("failed");
    expect((await host.run("comment", edit)).error).toBeUndefined();
    expect(addComment).toHaveBeenCalledExactlyOnceWith({
      projectId: "ryco",
      key: "APP-1",
      body: "Update",
    });
    await host.until(() => expect(page.read().state.revision).not.toBe(edit.revision));
    expect((await host.run("comment", edit)).error?.code).toBe("failed");
    expect(addComment).toHaveBeenCalledTimes(1);
  });

  it("only accepts offered transitions, and re-reads after a move", async () => {
    const page = await openDetail();
    const edit = { ...item, revision: page.read().state.revision };
    expect((await host.run("transition", { ...edit, transitionId: "unknown" })).error?.code).toBe(
      "failed",
    );
    get.mockResolvedValueOnce({ ...detail, state: "done", transitions: [] });
    expect((await host.run("transition", { ...edit, transitionId: "42" })).error).toBeUndefined();
    expect(transition).toHaveBeenCalledExactlyOnceWith({
      projectId: "ryco",
      key: "APP-1",
      transitionId: "42",
    });
    await host.until(() => expect(page.read().state.header?.stateLabel).toBe("Done"));
    expect(page.read().state.transitions).toEqual([]);
  });

  it("hides changes for a viewer, and refuses stale or detached commands", async () => {
    const page = await openDetail();
    const previous = page.read().state.revision;
    page.close();
    expect(
      (await host.run("comment", { ...item, revision: previous, body: "Later" })).error?.code,
    ).toBe("failed");
    host.setConnected(STUDIO, true, "client");
    const viewer = await openDetail();
    const { revision, comment, task, transitions } = viewer.read().state;
    expect({ comment, task, transitions }).toEqual({ comment: null, task: null, transitions: [] });
    expect((await host.run("comment", { ...item, revision, body: "Later" })).error?.code).toBe(
      "failed",
    );
    expect((await host.run("addTask", { ...item, revision })).error?.code).toBe("failed");
    expect(addComment).not.toHaveBeenCalled();
  });
});
