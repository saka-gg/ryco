import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import { CONTENT_SEARCH_PAGE_LIMIT } from "@ryco/client-runtime/state/files";
import {
  ProjectSearchContentError,
  type ProjectContentMatch,
  type ProjectSearchContentInput,
  type ProjectSearchContentResult,
} from "@ryco/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { LAPTOP, startMachinesHost, STUDIO, thread } from "../../../test/support/chatsHost.ts";
import { eventually, settle } from "../../../test/support/eventually.ts";
import { purgeEnvironmentDeviceData } from "../../persistence/environmentDevicePurge.ts";
import { fileSearchContract } from "./contract.ts";
import { fileSearchFeature } from "./feature.ts";

const chat = { environmentId: STUDIO, threadId: "chat", projectId: null };
const project = { environmentId: STUDIO, threadId: null, projectId: "ryco" };
const path = "src/login.ts";
const workingTree = "/work/trees/login";

function match(lineNumber: number, file = path): ProjectContentMatch {
  return { path: file, lineNumber, preview: "a test here", ranges: [{ start: 2, end: 6 }] };
}

async function start() {
  const searchContent = vi.fn(
    async (
      _request: ProjectSearchContentInput,
      _options: { signal: AbortSignal },
    ): Promise<ProjectSearchContentResult> => ({ matches: [match(7)] }),
  );
  const host = await startMachinesHost(fileSearchContract, fileSearchFeature, {
    start: (core) => core.composer.start(),
    api: { projects: { searchContent } },
  });
  for (const environmentId of [STUDIO, LAPTOP]) {
    host.addMachine(environmentId, environmentId, "owner", (config) => ({
      ...config,
      environment: {
        ...config.environment,
        capabilities: {
          ...config.environment.capabilities,
          projectContentSearch: environmentId === STUDIO,
        },
      },
    }));
    host.sync([thread("chat", { worktreePath: workingTree })], { environmentId });
  }
  return { ...host, searchContent };
}

let host: Awaited<ReturnType<typeof start>>;
beforeEach(async () => {
  host = await start();
});
afterEach(async () => {
  host.dispose();
  await i18n.select(resolveLocaleSelection("en", []));
  expect(host.logged).toEqual([]);
});

describe("find in all files", () => {
  it("groups matching lines by file in the chat worktree and highlights the returned spans", async () => {
    const page = host.open("page", chat);
    host.searchContent.mockResolvedValueOnce({
      matches: [match(7), match(12), match(30, "README.md")],
      partial: true,
    });
    expect((await host.run("query", { ...chat, query: "test" })).error).toBeUndefined();
    await eventually(() => expect(page.read().lists.rows).toHaveLength(5));
    expect(host.searchContent.mock.calls[0]?.[0]).toEqual({
      cwd: workingTree,
      query: "test",
      limit: CONTENT_SEARCH_PAGE_LIMIT,
    });
    expect(page.read().lists.rows).toMatchObject([
      { kind: "file", path, line: null },
      {
        kind: "match",
        path,
        line: 7,
        runs: [
          { text: "a ", match: false },
          { text: "test", match: true },
          { text: " here", match: false },
        ],
      },
      { kind: "match", path, line: 12 },
      { kind: "file", path: "README.md", line: null },
      { kind: "match", path: "README.md", line: 30 },
    ]);
    expect(page.read().state.footer).toBe("Only part of this workspace was searched.");
    expect(page.read().state.status).toBe("3 matches");
    await i18n.select(resolveLocaleSelection("de", ["de"]));
    await eventually(() => expect(page.read().state.title).toBe("In Dateien suchen"));
    expect(page.read().state.footer).toBe("Nur ein Teil dieses Arbeitsbereichs wurde durchsucht.");
    expect(page.read().state.status).toBe("3 Treffer");
    expect(page.read().state.query).toBe("test");
    expect(host.searchContent).toHaveBeenCalledTimes(1);
  });

  it("keeps repeated line hits distinct and never offers paths outside the workspace", async () => {
    const page = host.open("page", project);
    host.searchContent.mockResolvedValueOnce({
      matches: [
        match(1, "../outside.txt"),
        match(4),
        match(4),
        match(9, "/elsewhere.txt"),
        match(10, "bad\0name"),
      ],
    });
    await host.run("query", { ...project, query: "test" });
    await eventually(() => expect(page.read().lists.rows.length).toBeGreaterThan(0));
    const rows = page.read().lists.rows;
    expect(rows.map((row) => row.path)).toEqual([path, path, path]);
    expect(rows.map((row) => row.line)).toEqual([null, 4, 4]);
    expect(new Set(rows.map((row) => row.id)).size).toBe(3);
  });

  it("preserves whitespace and restarts project searches from the first page when options change", async () => {
    const page = host.open("page", project);
    await host.run("query", { ...project, query: "a" });
    await eventually(() => expect(page.read().state.footer).toBeTruthy());
    expect(host.searchContent).not.toHaveBeenCalled();
    host.searchContent.mockResolvedValueOnce({ matches: [match(3)], nextCursor: "page-two" });
    await host.run("query", { ...project, query: " test " });
    await eventually(() => expect(page.read().state.more).toBeTruthy());
    const base = { cwd: "/work/ryco", query: " test ", limit: CONTENT_SEARCH_PAGE_LIMIT };
    expect(host.searchContent.mock.calls[0]?.[0]).toEqual(base);
    const options = { caseSensitive: true, wholeWord: true };
    await host.run("options", { ...project, ...options });
    await eventually(() => expect(page.read().lists.rows[1]?.line).toBe(7));
    expect(host.searchContent.mock.calls[1]?.[0]).toEqual({ ...base, ...options });
    expect(page.read().state).toMatchObject({ ...options, more: null, query: " test " });
    await host.run("query", { ...project, query: "" });
    await eventually(() => expect(page.read().lists.rows).toEqual([]));
    expect(host.searchContent).toHaveBeenCalledTimes(2);
  });

  it("requires an explicit continuation after timeout and pages with the exact next cursor", async () => {
    const page = host.open("page", chat);
    host.searchContent
      .mockResolvedValueOnce({ matches: [], timedOut: true, nextCursor: "continue" })
      .mockResolvedValueOnce({ matches: [match(7)], nextCursor: "last" })
      .mockResolvedValueOnce({ matches: [match(2, "test.ts")] });
    await host.run("query", { ...chat, query: "test" });
    await eventually(() => expect(page.read().state.keepSearching).toBeTruthy());
    expect(page.read().state.more).toBeNull();
    await host.run("more", chat);
    expect(host.searchContent).toHaveBeenCalledTimes(1);
    await host.run("keepSearching", chat);
    await eventually(() => expect(page.read().state.more).toBeTruthy());
    expect(page.read().state.keepSearching).toBeNull();
    await host.run("more", chat);
    await eventually(() => expect(page.read().lists.rows).toHaveLength(4));
    expect(host.searchContent.mock.calls.map(([request]) => request.cursor)).toEqual([
      undefined,
      "continue",
      "last",
    ]);
    expect(page.read().state.more).toBeNull();
    expect(page.read().lists.rows.map((row) => row.line)).toEqual([null, 7, null, 2]);
  });

  it("retries a failed first page without displaying the machine's diagnostic", async () => {
    const page = host.open("page", project);
    host.searchContent.mockRejectedValueOnce(new Error("diagnostic from the machine"));
    await host.run("query", { ...project, query: "test" });
    await eventually(() => expect(page.read().state.retry).toBeTruthy());
    expect(page.read().state.error).toBeTruthy();
    expect(JSON.stringify(page.read())).not.toContain("diagnostic");
    await host.run("retry", project);
    await eventually(() => expect(page.read().lists.rows[1]?.line).toBe(7));
    expect(host.searchContent.mock.calls[1]?.[0]).toEqual(host.searchContent.mock.calls[0]?.[0]);
    expect(page.read().state).toMatchObject({ error: null, retry: null, status: "1 match" });
  });

  it("keeps earlier results on failure and retries a rejected cursor from the beginning", async () => {
    const page = host.open("page", project);
    host.searchContent
      .mockResolvedValueOnce({ matches: [match(4)], nextCursor: "expired" })
      .mockRejectedValueOnce(
        new ProjectSearchContentError({ reason: "cursor", message: "expired" }),
      );
    await host.run("query", { ...project, query: "test" });
    await eventually(() => expect(page.read().state.more).toBeTruthy());
    await host.run("more", project);
    await eventually(() => expect(page.read().state.retry).toBeTruthy());
    expect(page.read().state.error).toBeTruthy();
    expect(page.read().lists.rows[1]?.line).toBe(4);
    await host.run("retry", project);
    await eventually(() => expect(page.read().lists.rows[1]?.line).toBe(7));
    expect(host.searchContent.mock.calls.map(([request]) => request.cursor)).toEqual([
      undefined,
      "expired",
      undefined,
    ]);
    expect(page.read().state).toMatchObject({ error: null, retry: null, more: null });
  });

  it("does not run a search on an older machine or substitute another workspace", async () => {
    for (const scope of [
      { ...chat, environmentId: LAPTOP },
      { ...chat, threadId: "missing" },
      { ...chat, projectId: "ryco" },
    ]) {
      const page = host.open("page", scope);
      expect(page.read().state.problem).toBeTruthy();
      await host.run("query", { ...scope, query: "test" });
      await host.run("options", { ...scope, caseSensitive: true, wholeWord: true });
      expect(page.read().lists.rows).toEqual([]);
    }
    await settle();
    expect(host.searchContent).not.toHaveBeenCalled();
  });

  it("withdraws an in-flight search on disconnect and ignores its late results", async () => {
    const page = host.open("page", chat);
    const pending = Promise.withResolvers<ProjectSearchContentResult>();
    host.searchContent.mockReturnValueOnce(pending.promise);
    await host.run("query", { ...chat, query: "test" });
    await eventually(() => expect(host.searchContent).toHaveBeenCalledTimes(1));
    const signal = host.searchContent.mock.calls[0]?.[1].signal;
    expect(signal?.aborted).toBe(false);
    host.setSocketOpen(STUDIO, false);
    await eventually(() => expect(page.read().state.problem).toBeTruthy());
    expect(signal?.aborted).toBe(true);
    pending.resolve({ matches: [match(99)] });
    await settle();
    expect(page.read().lists.rows).toEqual([]);
    host.setSocketOpen(STUDIO, true);
    await eventually(() => expect(page.read().lists.rows[1]?.line).toBe(7));
  });

  it("clears this machine’s query, options and results even while a page is on the way", async () => {
    const page = host.open("page", chat);
    const pending = Promise.withResolvers<ProjectSearchContentResult>();
    host.searchContent
      .mockResolvedValueOnce({ matches: [match(2)], nextCursor: "after" })
      .mockReturnValueOnce(pending.promise);
    await host.run("options", { ...chat, caseSensitive: true, wholeWord: true });
    await host.run("query", { ...chat, query: "test" });
    await eventually(() => expect(page.read().state.more).toBeTruthy());
    await host.run("more", chat);
    await eventually(() => expect(host.searchContent).toHaveBeenCalledTimes(2));
    const signal = host.searchContent.mock.calls[1]?.[1].signal;
    await purgeEnvironmentDeviceData(LAPTOP);
    expect(signal?.aborted).toBe(false);
    expect(page.read().lists.rows).toHaveLength(2);
    await purgeEnvironmentDeviceData(STUDIO);
    expect(signal?.aborted).toBe(true);
    pending.resolve({ matches: [match(8)] });
    await settle();
    expect(page.read().state).toMatchObject({
      query: "",
      caseSensitive: false,
      wholeWord: false,
      more: null,
    });
    expect(page.read().lists.rows).toEqual([]);
    expect(host.searchContent).toHaveBeenCalledTimes(2);
  });

  it("forgets the search when a thread moves to a different checkout", async () => {
    const page = host.open("page", chat);
    await host.run("options", { ...chat, caseSensitive: true, wholeWord: true });
    await host.run("query", { ...chat, query: "private" });
    await eventually(() => expect(page.read().lists.rows).toHaveLength(2));
    host.sync([thread("chat", { worktreePath: "/work/trees/other" })]);
    await eventually(() => expect(page.read().state.query).toBe(""));
    expect(page.read().state).toMatchObject({ caseSensitive: false, wholeWord: false });
    expect(page.read().lists.rows).toEqual([]);
    expect(host.searchContent).toHaveBeenCalledTimes(1);
    await host.run("query", { ...chat, query: "changed" });
    await eventually(() => expect(host.searchContent).toHaveBeenCalledTimes(2));
    expect(host.searchContent.mock.calls[1]?.[0]).toMatchObject({
      cwd: "/work/trees/other",
      query: "changed",
    });
  });

  it("withdraws a superseded query and disposes the remaining search when the page closes", async () => {
    const page = host.open("page", chat);
    const first = Promise.withResolvers<ProjectSearchContentResult>();
    const second = Promise.withResolvers<ProjectSearchContentResult>();
    host.searchContent.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    await host.run("query", { ...chat, query: "old" });
    await eventually(() => expect(host.searchContent).toHaveBeenCalledTimes(1));
    await host.run("query", { ...chat, query: "new" });
    await eventually(() => expect(host.searchContent).toHaveBeenCalledTimes(2));
    expect(host.searchContent.mock.calls[0]?.[1].signal.aborted).toBe(true);
    first.resolve({ matches: [match(42)] });
    await settle();
    expect(page.read().lists.rows).toEqual([]);
    page.close();
    expect(host.searchContent.mock.calls[1]?.[1].signal.aborted).toBe(true);
    second.resolve({ matches: [match(99)] });
    await settle();
    expect(host.open("page", chat).read().lists.rows).toEqual([]);
  });
});
