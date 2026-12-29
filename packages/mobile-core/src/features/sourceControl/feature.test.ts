import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { HERE, startThreadHost } from "../../../test/support/threadHost.ts";
import type { TopicDefinition } from "../../bridge/define.ts";
import { setSavedQueryStore } from "../../persistence/savedQueries.ts";
import { createMemorySavedQueryStore } from "../../persistence/savedQueries.testSupport.ts";
import { isReachable } from "./checkouts.ts";
import type { sourceControlContract } from "./contract.ts";

type Topics = (typeof sourceControlContract)["topics"];

const PLACE = { environmentId: HERE.environmentId, projectId: "project-1", worktreeId: null };
const STATUS = {
  isRepo: true,
  hasPrimaryRemote: true,
  isDefaultRef: true,
  refName: "main",
  hasWorkingTreeChanges: true,
  workingTree: {
    files: [{ path: "src/a.ts", insertions: 2, deletions: 1 }],
    insertions: 2,
    deletions: 1,
  },
  hasUpstream: true,
  aheadCount: 1,
  behindCount: 0,
  pr: null,
};
const ref = (name: string, fields: object = {}) => ({
  name,
  current: false,
  isDefault: false,
  worktreePath: null,
  ...fields,
});
const REFS = {
  refs: [ref("main", { current: true, isDefault: true }), ref("fix/login")],
  isRepo: true,
  hasPrimaryRemote: true,
  nextCursor: null,
  totalCount: 2,
};
const PUSH = { ...PLACE, action: "push", message: "", branch: null };

let host: ReturnType<typeof startThreadHost>;
let saved: ReturnType<typeof createMemorySavedQueryStore>;
let current = STATUS;
const vcs = {
  refreshStatus: vi.fn(async () => structuredClone(current)),
  onStatus: vi.fn(() => () => undefined),
  listRefs: vi.fn(async (_input: { readonly query?: string }) => structuredClone(REFS)),
  switchRef: vi.fn(async () => ({})),
};
const runStackedAction = vi.fn(async (_input: object) => ({ toast: { title: "Pushed" } }));

const start = () => {
  host = startThreadHost();
  Object.assign(host.machine, { vcs, git: { runStackedAction } });
};
const status = () => {
  const id = host.bridge.subscribe("sourceControl.status", PLACE);
  return () => host.bridge.value<Topics["status"] & TopicDefinition>(id);
};
const branches = (query = "") => {
  const id = host.bridge.subscribe("sourceControl.branches", { ...PLACE, query });
  return () => host.bridge.value<Topics["branches"] & TopicDefinition>(id);
};
/** The next start of the app, on the same phone. */
const restart = async () => {
  await saved.flush();
  host.dispose();
  start();
};

beforeEach(() => {
  current = STATUS;
  vi.clearAllMocks();
  vcs.refreshStatus.mockImplementation(async () => structuredClone(current));
  saved = createMemorySavedQueryStore({ now: () => Date.now() - 3 * 3_600_000 });
  setSavedQueryStore(saved);
  start();
});
afterEach(() => {
  expect(host.logged).toEqual([]);
  host.dispose();
  setSavedQueryStore(null);
});

describe("the status", () => {
  it("shows what was saved while the machine is away, says how old it is and lets nothing run", async () => {
    const before = status();
    await vi.waitFor(() => expect(before().state).toMatchObject({ push: { enabled: true } }));
    await restart();
    host.goOffline();
    const read = status();
    await vi.waitFor(() => expect(read().state.ready).toBe(true));
    expect(read().state).toMatchObject({
      branch: "main",
      empty: null,
      loading: false,
      notice: "Studio is offline. Last checked 3 hours ago.",
      push: { enabled: false },
      commit: { enabled: false },
    });
    expect(read().lists.changes).toHaveLength(1);
  });

  it("shows a saved status while it asks, and acts only on the machine's own", async () => {
    const before = status();
    await vi.waitFor(() => expect(before().state.ready).toBe(true));
    await restart();
    let answer: (status: typeof STATUS) => void = () => undefined;
    vcs.refreshStatus.mockImplementationOnce(() => new Promise((done) => (answer = done)));
    const read = status();
    await vi.waitFor(() => expect(read().state.ready).toBe(true));
    expect(read().state).toMatchObject({ loading: true, push: { enabled: false } });
    answer({ ...STATUS, refName: "other" });
    await vi.waitFor(() =>
      expect(read().state).toMatchObject({
        branch: "other",
        loading: false,
        push: { enabled: true },
      }),
    );
  });

  it("offers to ask again when the machine could not read it", async () => {
    vcs.refreshStatus.mockRejectedValueOnce(new Error("Git is not installed."));
    const read = status();
    await vi.waitFor(() =>
      expect(read().state).toMatchObject({
        empty: { detail: "Git is not installed." },
        retryLabel: "Try again",
      }),
    );
    await host.bridge.run("sourceControl.refresh", PLACE);
    await vi.waitFor(() => expect(read().state).toMatchObject({ empty: null, ready: true }));
  });

  it("takes a status from an earlier visit for an old one, also when it cannot be read again", async () => {
    current = { ...STATUS, isDefaultRef: false, refName: "feature" };
    const id = host.bridge.subscribe("sourceControl.status", PLACE);
    const first = () => host.bridge.value<Topics["status"] & TopicDefinition>(id);
    await vi.waitFor(() => expect(first().state).toMatchObject({ push: { enabled: true } }));
    host.bridge.post({ type: "unsubscribe", id });

    let answer: (status: typeof STATUS) => void = () => undefined;
    vcs.refreshStatus.mockImplementation(() => new Promise((done) => (answer = done)));
    const read = status();
    await vi.waitFor(() => expect(read().state.branch).toBe("feature"));
    expect(read().state).toMatchObject({ push: { enabled: false } });
    const asking = host.bridge.run("sourceControl.run", { ...PUSH, choice: null });
    await host.settle();
    expect(runStackedAction).not.toHaveBeenCalled();
    answer(structuredClone(STATUS));
    expect((await asking).value).toMatchObject({ confirmation: { title: "Push to main?" } });

    vcs.refreshStatus.mockRejectedValue(new Error("No."));
    await host.bridge.run("sourceControl.refresh", PLACE);
    await vi.waitFor(() => expect(read().state.notice).toBe("No."));
    expect(read().state).toMatchObject({ branch: "main", push: { enabled: false } });
  });

  it("follows the machine again after a reconnect", async () => {
    const read = status();
    await vi.waitFor(() => expect(read().state).toMatchObject({ push: { enabled: true } }));
    host.setConnected(false);
    host.sync();
    await vi.waitFor(() => expect(read().state.notice).toMatch(/offline/));
    expect(read().state).toMatchObject({ push: { enabled: false } });
  });

  it("says how old it is while the connection is tried again, which keeps its api", async () => {
    const read = status();
    await vi.waitFor(() => expect(read().state).toMatchObject({ push: { enabled: true } }));
    const { runtimeStore } = host.core.registry.catalog;
    runtimeStore.getState().patch(HERE.environmentId, { connectionState: "connecting" });
    await vi.waitFor(() =>
      expect(read().state.notice).toMatch(/^Studio is offline\. Last checked/),
    );
    expect(read().state).toMatchObject({ ready: true, push: { enabled: false } });
    runtimeStore.getState().patch(HERE.environmentId, { connectionState: "connected" });
    await vi.waitFor(() =>
      expect(read().state).toMatchObject({ notice: null, push: { enabled: true } }),
    );
  });
});

describe("a machine", () => {
  const api = {} as Parameters<typeof isReachable>[0];
  it("still answers reads after a send that nobody confirmed", () => {
    expect(isReachable(api, { connectionState: "offline" })).toBe(false);
    expect(isReachable(api, { connectionState: "offline", deliveryUnknown: true })).toBe(true);
    expect(isReachable(undefined, { connectionState: "offline", deliveryUnknown: true })).toBe(
      false,
    );
    expect(isReachable(api, { connectionState: "read-only" })).toBe(true);
  });
});

describe("an action", () => {
  it("asks before the default branch takes a push", async () => {
    const read = status();
    await vi.waitFor(() => expect(read().state).toMatchObject({ push: { enabled: true } }));
    const asked = await host.bridge.run("sourceControl.run", { ...PUSH, choice: null });
    expect(asked.value).toMatchObject({ done: null, confirmation: { title: expect.any(String) } });
    expect(runStackedAction).not.toHaveBeenCalled();
    const done = await host.bridge.run("sourceControl.run", {
      ...PUSH,
      branch: "main",
      choice: "continue",
    });
    expect(done.value).toMatchObject({ confirmation: null, done: { title: "Pushed" } });
    expect(runStackedAction.mock.calls[0]?.[0]).toMatchObject({
      cwd: "/work/ryco",
      action: "push",
    });
  });

  it("does nothing when the checkout has left the branch the question was about", async () => {
    const read = status();
    await vi.waitFor(() => expect(read().state).toMatchObject({ push: { enabled: true } }));
    current = { ...STATUS, refName: "other", isDefaultRef: false };
    await host.bridge.run("sourceControl.refresh", PLACE);
    const answer = { ...PUSH, branch: "main", choice: "continue" };
    const refused = await host.bridge.run("sourceControl.run", answer);
    expect(refused.error).toMatchObject({ message: expect.stringMatching(/on “other” now/) });
    expect(runStackedAction).not.toHaveBeenCalled();
  });

  it("finds out which branch it is before it decides whether to ask", async () => {
    const asked = await host.bridge.run("sourceControl.run", { ...PUSH, choice: null });
    expect(asked.value).toMatchObject({
      confirmation: { title: "Push to main?", branch: "main", featureLabel: null },
    });
    host.dispose();
    start();
    vcs.refreshStatus.mockRejectedValue(new Error("No."));
    const refused = await host.bridge.run("sourceControl.run", { ...PUSH, choice: null });
    expect(refused.error).toMatchObject({ code: "not-ready" });
    expect(runStackedAction).not.toHaveBeenCalled();
  });

  it("runs once however often it is tapped", async () => {
    current = { ...STATUS, isDefaultRef: false, refName: "fix/login" };
    const read = status();
    await vi.waitFor(() => expect(read().state).toMatchObject({ push: { enabled: true } }));
    let finish: () => void = () => undefined;
    runStackedAction.mockImplementationOnce(
      () => new Promise((done) => (finish = () => done({ toast: { title: "Pushed" } }))),
    );
    const first = host.bridge.run("sourceControl.run", { ...PUSH, choice: null });
    const second = await host.bridge.run("sourceControl.run", { ...PUSH, choice: null });
    expect(second.error).toMatchObject({ code: "not-ready" });
    expect(read().state).toMatchObject({ progress: "Pushing…", push: { running: true } });
    finish();
    expect((await first).value).toMatchObject({ done: { title: "Pushed" } });
    expect(runStackedAction).toHaveBeenCalledTimes(1);
  });

  it("says the machine's own sentence, or that nobody knows", async () => {
    current = { ...STATUS, isDefaultRef: false };
    const read = status();
    await vi.waitFor(() => expect(read().state).toMatchObject({ push: { enabled: true } }));
    runStackedAction.mockRejectedValueOnce(new Error("The remote has newer commits."));
    const refused = await host.bridge.run("sourceControl.run", { ...PUSH, choice: null });
    expect(refused.error).toMatchObject({ message: "The remote has newer commits." });
    runStackedAction.mockImplementationOnce(async () => {
      host.setConnected(false);
      throw new Error("Socket closed");
    });
    const lost = await host.bridge.run("sourceControl.run", { ...PUSH, choice: null });
    expect(lost.error?.message).toMatch(/It may have worked/);
  });
});

describe("the branches", () => {
  it("shows the ones at hand while the machine searches, and offers a new name only after", async () => {
    const all = branches();
    await vi.waitFor(() => expect(all().lists.local).toHaveLength(2));
    let answer: (refs: typeof REFS) => void = () => undefined;
    vcs.listRefs.mockImplementationOnce(() => new Promise((done) => (answer = done)));
    const read = branches("fix");
    expect(read().lists.local.map(({ name }) => name)).toEqual(["fix/login"]);
    expect(read().state).toMatchObject({ loading: true, createName: null });
    await vi.waitFor(() => expect(vcs.listRefs).toHaveBeenCalledTimes(2));
    answer({ ...REFS, refs: [ref("fix/login"), ref("old/fix")] });
    await vi.waitFor(() => expect(read().lists.local).toHaveLength(2));
    expect(read().state).toMatchObject({ loading: false, createName: "fix" });
  });

  it("shows the saved ones while the machine is away, for reading", async () => {
    const before = branches();
    await vi.waitFor(() => expect(before().lists.local).toHaveLength(2));
    await restart();
    host.goOffline();
    const read = branches();
    await vi.waitFor(() => expect(read().lists.local).toHaveLength(2));
    expect(read().state).toMatchObject({
      error: null,
      loading: false,
      notice: expect.stringMatching(/3 hours ago/),
    });
    expect(read().lists.local.every(({ enabled }) => !enabled)).toBe(true);
  });
});
