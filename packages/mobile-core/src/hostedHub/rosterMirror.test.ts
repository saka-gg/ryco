import type { HostedHubNode } from "@ryco/client-runtime/authorization";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { eventually } from "../../test/support/eventually.ts";
import { hubNode } from "../../test/support/hubFixtures.ts";
import {
  getCachedHubNodeRoster,
  reconcileHubNodeRoster,
  resetCachedHubNodeRosterForTests,
} from "./nodeRoster.ts";
import { installHubRosterMirror, type HubRosterMirrorDeps } from "./rosterMirror.ts";

type HubState = ReturnType<HubRosterMirrorDeps["store"]["getState"]>;

const A = hubNode("a");
const B = hubNode("b");
const recordOf = (node: HostedHubNode) => reconcileHubNodeRoster([], [node], 1).roster[0]!;
const listed = (nodes: ReadonlyArray<HostedHubNode>) => ({
  directoryStatus: "ready" as const,
  nodes,
});

function mirror({
  direct = [],
  loadStored,
}: {
  readonly direct?: ReadonlyArray<string>;
  readonly loadStored?: HubRosterMirrorDeps["loadStored"];
} = {}) {
  let state: HubState = { directoryStatus: "idle", nodes: [] };
  let notify = () => {};
  let end = () => {};
  const forgotten: string[] = [];
  const saved: string[][] = [];
  const stop = installHubRosterMirror({
    store: {
      getState: () => state,
      subscribe: (listener) => {
        notify = listener;
        return vi.fn();
      },
    },
    subscribeAccountEnded: (listener) => {
      end = listener;
      return vi.fn();
    },
    now: () => 1,
    hasDirectEnvironment: (environmentId) => direct.includes(environmentId),
    forgetEnvironment: (environmentId) => forgotten.push(environmentId),
    onChanged: (nodes) => saved.push(nodes.map((node) => node.label)),
    ...(loadStored ? { loadStored } : {}),
  });
  const set = (next: Partial<HubState>) => {
    state = { ...state, ...next };
    notify();
  };
  return {
    stop,
    forgotten,
    saved,
    set,
    /** As the controller ends an account: the store is cleared, then the end is said. */
    end: () => {
      set({ directoryStatus: "idle", nodes: [] });
      end();
    },
  };
}

const roster = () => getCachedHubNodeRoster().map((node) => node.label);

afterEach(() => {
  resetCachedHubNodeRosterForTests();
  vi.useRealTimers();
});

describe("the roster mirror", () => {
  it("follows a ready directory only", () => {
    const { set, forgotten } = mirror();
    set(listed([A, B]));
    expect(roster()).toEqual(["Machine a", "Machine b"]);
    set({ directoryStatus: "loading", nodes: [] });
    expect(roster()).toEqual(["Machine a", "Machine b"]);
    expect(forgotten).toEqual([]);
  });

  it("forgets a machine the account no longer lists", () => {
    const { set, forgotten } = mirror();
    set(listed([A, B]));
    set(listed([B]));
    expect(roster()).toEqual(["Machine b"]);
    expect(forgotten).toEqual([A.environmentId]);
  });

  it("forgets every machine when the account ends except those paired directly too", () => {
    const { set, end, saved, forgotten } = mirror({ direct: [B.environmentId] });
    set(listed([A, B]));
    end();
    expect(roster()).toEqual([]);
    expect(saved.at(-1)).toEqual([]);
    expect(forgotten).toEqual([A.environmentId]);
  });

  it("keeps the roster until an account ends", () => {
    const { set, forgotten } = mirror();
    set(listed([A]));
    set({ directoryStatus: "idle", nodes: [] });
    expect(roster()).toEqual(["Machine a"]);
    expect(forgotten).toEqual([]);
  });

  describe("with the roster of an earlier run", () => {
    const stored = async () => [A, B].map(recordOf);

    it("shows it, and forgets what the account does not list any more", async () => {
      const { set, forgotten } = mirror({ loadStored: stored });
      await eventually(() => expect(roster()).toEqual(["Machine a", "Machine b"]));
      expect(forgotten).toEqual([]);
      set(listed([B]));
      expect(forgotten).toEqual([A.environmentId]);
    });

    it("compares a listing that came first once it is read", async () => {
      const { set, saved, forgotten } = mirror({ loadStored: stored });
      set(listed([B]));
      expect(saved).toEqual([]);
      await eventually(() => expect(forgotten).toEqual([A.environmentId]));
      expect(roster()).toEqual(["Machine b"]);
      expect(saved.at(-1)).toEqual(["Machine b"]);
    });

    it("forgets all of it when the account ended before it was read", async () => {
      const { end, saved, forgotten } = mirror({
        direct: [B.environmentId],
        loadStored: stored,
      });
      end();
      await eventually(() => expect(forgotten).toEqual([A.environmentId]));
      expect(roster()).toEqual([]);
      expect(saved).toEqual([[]]);
    });

    it("forgets what the ended account stored of a machine the next one lists too", async () => {
      const { set, end, forgotten } = mirror({ loadStored: stored });
      end();
      set(listed([B]));
      await eventually(() =>
        expect(forgotten.toSorted()).toEqual([A.environmentId, B.environmentId]),
      );
      expect(roster()).toEqual(["Machine b"]);
    });

    it("saves nothing over one it cannot read, and reads it again", async () => {
      vi.useFakeTimers();
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const loadStored = vi.fn(stored).mockRejectedValueOnce(new Error("Locked."));
      const { set, end, saved, forgotten } = mirror({ loadStored });
      set(listed([B]));
      end();
      await vi.advanceTimersByTimeAsync(500);
      expect({ saved, forgotten }).toEqual({ saved: [], forgotten: [] });
      await vi.advanceTimersByTimeAsync(500);
      expect(loadStored).toHaveBeenCalledTimes(2);
      expect(forgotten.toSorted()).toEqual([A.environmentId, B.environmentId]);
      expect(saved).toEqual([[]]);
    });
  });
});
