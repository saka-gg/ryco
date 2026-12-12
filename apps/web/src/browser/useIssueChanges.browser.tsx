import { EnvironmentId, ProjectId, type IssueChange, type IssueChangeScope } from "@ryco/contracts";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { renderHook } from "vitest-browser-react";

import { AppAtomRegistryProvider } from "../rpc/atomRegistry";
import { resetIssuesAtomsForTests } from "../rpc/issuesAtoms";
import { useIssueDetail, useIssueList } from "../rpc/useIssues";

const runtime = vi.hoisted(() => {
  function node(title: string) {
    const release = vi.fn();
    const subscribeChanges = vi.fn(
      (_input: { scope: IssueChangeScope }, _send: (change: IssueChange) => void) => release,
    );
    const get = vi.fn(async () => ({ title }));
    const list = vi.fn(async () => ({ issues: [], sources: [] }));
    return { client: { issues: { subscribeChanges, get, list } }, release };
  }
  return { node, connection: node("before restart"), allowed: true };
});

vi.mock("~/environments/runtime", () => ({
  requireEnvironmentConnection: () => runtime.connection,
  readEnvironmentConnection: () => runtime.connection,
  subscribeEnvironmentConnections: () => () => {},
}));
vi.mock("~/hostedHub/capabilities", () => ({
  useHostedRpcCapability: () => ({ allowed: runtime.allowed }),
  readHostedRpcCapability: () => ({ allowed: runtime.allowed }),
}));
vi.mock("~/hooks/useChatsAvailability", () => ({ useEnvironmentServerConfigSelector: () => true }));
vi.mock("~/store", () => ({
  useStore: (select: (state: unknown) => unknown) => select({}),
  selectEnvironmentState: () => ({ projectById: { project: { cwd: "/app" } } }),
}));

afterEach(() => {
  resetIssuesAtomsForTests();
  runtime.connection = runtime.node("before restart");
  runtime.allowed = true;
});

const environmentId = EnvironmentId.make("node");
const projectId = ProjectId.make("project");
const ref = { tracker: "linear", key: "TEAM-1" } as const;
const scope = { kind: "tracker", projectId, cwd: "/app" } as const;
const detail = { environmentId, projectId, ref };

it("keeps a standalone linked detail live and revalidates on a replacement client's empty feed", async () => {
  let showList = true;
  const first = runtime.connection;
  const hook = await renderHook(
    () => {
      useIssueList({
        environmentId,
        projectId,
        cwd: scope.cwd,
        trackers: ["linear"],
        state: "open",
        query: "",
        enabled: showList,
      });
      return useIssueDetail(detail);
    },
    { wrapper: AppAtomRegistryProvider },
  );
  try {
    const { subscribeChanges, get } = first.client.issues;
    expect(subscribeChanges).toHaveBeenCalledTimes(1);
    const [input, send] = subscribeChanges.mock.calls[0]!;
    expect(input.scope).toEqual(scope);
    send({ kind: "resync", feed: "first", sequence: 0 });
    await expect.poll(() => hook.result.current.data?.title).toBe("before restart");
    showList = false;
    await hook.rerender();
    expect(first.release).not.toHaveBeenCalled();
    send({ ...scope, ref });
    expect(get).toHaveBeenCalledTimes(2);
    const next = runtime.node("after restart");
    runtime.connection = next;
    send({ ...scope, ref });
    expect(next.client.issues.get).not.toHaveBeenCalled();
    await hook.rerender();
    expect(first.release).toHaveBeenCalledOnce();
    const sendNext = next.client.issues.subscribeChanges.mock.calls[0]![1];
    sendNext({ kind: "resync", feed: "next", sequence: 0 });
    await expect.poll(() => hook.result.current.data?.title).toBe("after restart");
    expect(next.client.issues.get).toHaveBeenCalledOnce();
  } finally {
    await hook.unmount();
  }
});

it("ignores hints after authority changes, including before React has cleaned up the listener", async () => {
  const first = runtime.connection;
  const hook = await renderHook(() => useIssueDetail(detail), { wrapper: AppAtomRegistryProvider });
  try {
    const { subscribeChanges, get } = first.client.issues;
    const send = subscribeChanges.mock.calls[0]![1];
    send({ kind: "resync", feed: "first", sequence: 0 });
    runtime.allowed = false;
    send({ ...scope, ref });
    expect(get).toHaveBeenCalledOnce();
    await hook.rerender();
    expect(first.release).toHaveBeenCalledOnce();
    runtime.allowed = true;
    await hook.rerender();
    subscribeChanges.mock.calls[1]![1]({ kind: "resync", feed: "first", sequence: 0 });
    expect(get).toHaveBeenCalledTimes(2);
  } finally {
    await hook.unmount();
  }
});
