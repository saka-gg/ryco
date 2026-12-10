import { type EnvironmentApi, EnvironmentId, type VcsListRefsResult } from "@ryco/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { renderHook } from "vitest-browser-react";

import { resetAppAtomRegistryForTests } from "@ryco/client-runtime/rpc";
import { AppAtomRegistryProvider } from "../rpc/atomRegistry";
import { prefetchBranches, resetGitAtomsForTests } from "../rpc/gitAtoms";
import { useGitBranches } from "../rpc/useGit";
import {
  __resetEnvironmentApiOverridesForTests,
  __setEnvironmentApiOverrideForTests,
} from "../environmentApi";

const ENVIRONMENT = EnvironmentId.make("environment-a");
const TARGET = { environmentId: ENVIRONMENT, cwd: "/repo", query: "" } as const;
const listRefsSpy = vi.fn<(input: unknown) => Promise<VcsListRefsResult>>();

beforeEach(() => {
  __setEnvironmentApiOverrideForTests(ENVIRONMENT, {
    vcs: { listRefs: listRefsSpy },
  } as unknown as EnvironmentApi);
});

function refsPage(name: string): VcsListRefsResult {
  return {
    refs: [{ name, current: true, isDefault: true, isRemote: false, worktreePath: null }],
    isRepo: true,
    hasPrimaryRemote: false,
    nextCursor: null,
    totalCount: 1,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  __resetEnvironmentApiOverridesForTests();
  resetGitAtomsForTests();
  resetAppAtomRegistryForTests();
  listRefsSpy.mockReset();
});

describe("useGitBranches readers that are not live", () => {
  // A closed branch picker sits on every open thread: it must show the cached
  // list without refetching it on mount (each thread switch) or polling it.
  it("reads a loaded list without fetching it again, however old", async () => {
    listRefsSpy.mockResolvedValue(refsPage("main"));
    prefetchBranches(TARGET);
    await expect.poll(() => listRefsSpy.mock.calls.length).toBe(1);
    // Past the stale time a watcher would refetch on mount.
    const loadedAt = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(loadedAt + 60_000);

    const hook = await renderHook(() => useGitBranches({ ...TARGET, live: false }), {
      wrapper: AppAtomRegistryProvider,
    });
    await expect.poll(() => hook.result.current.refs.map((ref) => ref.name)).toEqual(["main"]);
    await hook.rerender();
    expect(listRefsSpy).toHaveBeenCalledTimes(1);
    await hook.unmount();
  });

  // A failed prefetch leaves a closed picker empty without retrying (its trigger stays enabled);
  // opening it makes the reader live, which loads the list.
  it("leaves a failed prefetch alone until the reader goes live", async () => {
    listRefsSpy.mockRejectedValueOnce(new Error("offline"));
    prefetchBranches(TARGET);
    await expect.poll(() => listRefsSpy.mock.calls.length).toBe(1);

    listRefsSpy.mockResolvedValue(refsPage("main"));
    let live = false;
    const hook = await renderHook(() => useGitBranches({ ...TARGET, live }), {
      wrapper: AppAtomRegistryProvider,
    });
    await hook.rerender();
    expect(listRefsSpy).toHaveBeenCalledTimes(1);
    expect(hook.result.current.refs).toEqual([]);

    live = true;
    await hook.rerender();
    await expect.poll(() => hook.result.current.refs.map((ref) => ref.name)).toEqual(["main"]);
    expect(listRefsSpy).toHaveBeenCalledTimes(2);
    await hook.unmount();
  });
});
