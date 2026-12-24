import type { HostedHubNode } from "@ryco/client-runtime/authorization";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { hubNode } from "../../test/support/hubFixtures.ts";
import { getCachedHubNodeRoster, resetCachedHubNodeRosterForTests } from "./nodeRoster.ts";
import { installHubRosterMirror, type HubRosterMirrorDeps } from "./rosterMirror.ts";

type HubState = ReturnType<HubRosterMirrorDeps["store"]["getState"]>;

const A = hubNode("a");
const B = hubNode("b");

function mirror(direct: ReadonlyArray<string> = []) {
  let state: HubState = { accountStatus: "authenticated", directoryStatus: "idle", nodes: [] };
  let notify = () => {};
  const forgotten: string[] = [];
  installHubRosterMirror({
    store: {
      getState: () => state,
      subscribe: (listener) => {
        notify = listener;
        return vi.fn();
      },
    },
    now: () => 1,
    hasDirectEnvironment: (environmentId) => direct.includes(environmentId),
    forgetEnvironment: (environmentId) => forgotten.push(environmentId),
  });
  return {
    forgotten,
    set: (next: Partial<HubState>) => {
      state = { ...state, ...next };
      notify();
    },
    listed: (nodes: ReadonlyArray<HostedHubNode>) => ({ directoryStatus: "ready" as const, nodes }),
  };
}

const roster = () => getCachedHubNodeRoster().map((node) => node.label);

afterEach(() => resetCachedHubNodeRosterForTests());

describe("the roster mirror", () => {
  it("follows a ready directory only", () => {
    const { set, listed, forgotten } = mirror();
    set(listed([A, B]));
    expect(roster()).toEqual(["Machine a", "Machine b"]);
    set({ directoryStatus: "loading", nodes: [] });
    expect(roster()).toEqual(["Machine a", "Machine b"]);
    expect(forgotten).toEqual([]);
  });

  it("forgets every machine on sign-out except those paired directly too", () => {
    const { set, listed, forgotten } = mirror([B.environmentId]);
    set(listed([A, B]));
    set({ accountStatus: "signed-out", directoryStatus: "idle", nodes: [] });
    expect(roster()).toEqual([]);
    expect(forgotten).toEqual([A.environmentId]);
  });

  it("forgets the roster when the session expires during a sign-out", () => {
    const { set, listed, forgotten } = mirror();
    set({ accountStatus: "authenticated", ...listed([A]) });
    set({ accountStatus: "signing-out" });
    set({ accountStatus: "session-expired", directoryStatus: "idle", nodes: [] });
    expect(forgotten).toEqual([]);
    set({ accountStatus: "signed-out" });
    expect(forgotten).toEqual([A.environmentId]);
    expect(roster()).toEqual([]);
  });

  it("forgets nothing when a sign-in after an expired session is cancelled", () => {
    const { set, listed, forgotten } = mirror();
    set(listed([A]));
    set({ accountStatus: "session-expired", directoryStatus: "idle", nodes: [] });
    set({ accountStatus: "authenticating" });
    set({ accountStatus: "signed-out" });
    expect(roster()).toEqual(["Machine a"]);
    expect(forgotten).toEqual([]);
    // Signed in again, the directory decides.
    set({ accountStatus: "authenticated", ...listed([B]) });
    expect(forgotten).toEqual([A.environmentId]);
  });

  it("keeps the roster when the session merely expired", () => {
    const { set, listed, forgotten } = mirror();
    set(listed([A]));
    set({ accountStatus: "session-expired", directoryStatus: "idle", nodes: [] });
    expect(roster()).toEqual(["Machine a"]);
    expect(forgotten).toEqual([]);
  });
});
