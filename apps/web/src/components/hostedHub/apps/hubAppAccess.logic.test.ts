import {
  DEFAULT_HUB_APP_ACCESS,
  HUB_APP_PERMISSIONS,
  type HubAppAccess,
  type HubAppNode,
} from "@ryco/contracts/hub-apps";
import { RelayNodeId } from "@ryco/contracts/relay";
import { describe, expect, it } from "vite-plus/test";

import { runtimeModeOptions } from "../../chat/sessionPolicyPresentation";

import {
  anyDeviceTakesApps,
  HUB_APP_PERMISSION_PRESENTATION,
  hubAppAccessIssue,
  hubAppAccessSentences,
  hubAppAccessSummary,
  hubAppNodeCeilingNote,
  hubAppProjectLimit,
  initialHubAppAccess,
  requestedButOff,
  runtimeModeExceeds,
  sameHubAppAccess,
  setHubAppNodeScopeKind,
  setHubAppNodeSelected,
  setHubAppPermission,
  setHubAppProjectLimit,
} from "./hubAppAccess.logic";

function node(letter: string, patch: Partial<HubAppNode> = {}): HubAppNode {
  return {
    nodeId: RelayNodeId.make(`node_${letter.repeat(22)}`),
    environmentId: `env_${letter.repeat(22)}`,
    label: `Device ${letter.toUpperCase()}`,
    role: "owner",
    status: "on",
    maxRuntimeMode: "full-access",
    approvals: "none",
    ...patch,
  };
}

const NOTHING: HubAppAccess = { ...DEFAULT_HUB_APP_ACCESS, permissions: [] };
const label = (mode: string) => mode;

describe("app permissions", () => {
  it("explains every permission the contract has", () => {
    expect(HUB_APP_PERMISSION_PRESENTATION.map((entry) => entry.permission).toSorted()).toEqual(
      HUB_APP_PERMISSIONS.toSorted(),
    );
  });

  it("turns on what a permission is of no use without", () => {
    expect(setHubAppPermission(NOTHING, "threads:write", true).permissions).toEqual([
      "projects:read",
      "threads:read",
      "threads:write",
    ]);
    expect(setHubAppPermission(NOTHING, "changes:read", true).permissions).toEqual([
      "threads:read",
      "changes:read",
    ]);
    expect(setHubAppPermission(NOTHING, "projects:write", true).permissions).toEqual([
      "projects:read",
      "projects:write",
    ]);
  });

  it("turns off what needs a permission that is taken away", () => {
    expect(setHubAppPermission(DEFAULT_HUB_APP_ACCESS, "threads:read", false).permissions).toEqual([
      "projects:read",
    ]);
    expect(setHubAppPermission(DEFAULT_HUB_APP_ACCESS, "threads:write", false).permissions).toEqual(
      ["projects:read", "threads:read", "changes:read"],
    );
  });
});

describe("what the connect page offers first", () => {
  it("is the app's own access when it connects again, unchanged", () => {
    const existing = { ...DEFAULT_HUB_APP_ACCESS, maxRuntimeMode: "approval-required" } as const;
    expect(initialHubAppAccess({ existing, requested: ["projects:write"] })).toBe(existing);
  });

  it("is the default when the app asks for nothing in particular", () => {
    expect(initialHubAppAccess({ existing: null, requested: [] })).toEqual(DEFAULT_HUB_APP_ACCESS);
  });

  it("never offers more than the default, and marks what else the app asked for", () => {
    const requested = ["projects:read", "threads:read", "projects:write"] as const;
    const access = initialHubAppAccess({ existing: null, requested });
    expect(access.permissions).toEqual(["projects:read", "threads:read"]);
    expect([...requestedButOff(access, requested)]).toEqual(["projects:write"]);
  });

  it("stays narrower when the app asks for less", () => {
    expect(
      initialHubAppAccess({ existing: null, requested: ["projects:read"] }).permissions,
    ).toEqual(["projects:read"]);
  });
});

describe("devices and projects", () => {
  const nodes = [node("a"), node("b"), node("c")];

  it("starts picking from every device, and forgets the picks for all of them", () => {
    const picked = setHubAppNodeScopeKind(DEFAULT_HUB_APP_ACCESS, "selected", nodes);
    expect(picked.nodeScope).toEqual({
      kind: "selected",
      nodeIds: nodes.map((entry) => entry.nodeId),
    });
    expect(setHubAppNodeScopeKind(picked, "all", nodes).nodeScope).toEqual({ kind: "all" });
  });

  it("adds and removes one device without a duplicate", () => {
    const picked = setHubAppNodeScopeKind(DEFAULT_HUB_APP_ACCESS, "selected", [nodes[0]!]);
    const twice = setHubAppNodeSelected(picked, nodes[0]!.nodeId, true);
    expect(twice.nodeScope).toEqual({ kind: "selected", nodeIds: [nodes[0]!.nodeId] });
    const none = setHubAppNodeSelected(picked, nodes[0]!.nodeId, false);
    expect(none.nodeScope).toEqual({ kind: "selected", nodeIds: [] });
    expect(hubAppAccessIssue(none)).toBe("Pick at least one device.");
  });

  it("limits one device's projects and leaves the others alone", () => {
    const first = setHubAppProjectLimit(DEFAULT_HUB_APP_ACCESS, nodes[0]!.nodeId, ["p1"]);
    const both = setHubAppProjectLimit(first, nodes[1]!.nodeId, ["p2", "p3"]);
    expect(hubAppProjectLimit(both, nodes[0]!.nodeId)).toEqual(["p1"]);
    expect(hubAppProjectLimit(both, nodes[2]!.nodeId)).toBeNull();
    // Every project again: no entry, rather than a list that misses later ones.
    const cleared = setHubAppProjectLimit(both, nodes[0]!.nodeId, null);
    expect(cleared.projectLimits).toEqual([{ nodeId: nodes[1]!.nodeId, projectIds: ["p2", "p3"] }]);
  });

  it("compares accesses by what they allow, not by the order of the clicks", () => {
    const one = setHubAppNodeScopeKind(DEFAULT_HUB_APP_ACCESS, "selected", nodes);
    const other = setHubAppNodeScopeKind(DEFAULT_HUB_APP_ACCESS, "selected", nodes.toReversed());
    expect(sameHubAppAccess(one, other)).toBe(true);
    expect(sameHubAppAccess(one, setHubAppNodeSelected(one, nodes[0]!.nodeId, false))).toBe(false);
    expect(
      sameHubAppAccess(
        DEFAULT_HUB_APP_ACCESS,
        setHubAppProjectLimit(DEFAULT_HUB_APP_ACCESS, nodes[0]!.nodeId, []),
      ),
    ).toBe(false);
  });

  it("knows whether any chosen device takes apps now", () => {
    const off = [node("a", { status: "off" }), node("b")];
    expect(anyDeviceTakesApps(DEFAULT_HUB_APP_ACCESS, off)).toBe(true);
    const onlyOff = setHubAppNodeScopeKind(DEFAULT_HUB_APP_ACCESS, "selected", [off[0]!]);
    expect(anyDeviceTakesApps(onlyOff, off)).toBe(false);
    expect(anyDeviceTakesApps(DEFAULT_HUB_APP_ACCESS, [])).toBe(false);
  });
});

describe("a device's own ceilings", () => {
  it("orders the modes from the one that asks most to the one that never asks", () => {
    expect(runtimeModeExceeds("full-access", "auto")).toBe(true);
    expect(runtimeModeExceeds("auto", "auto-accept-edits")).toBe(true);
    expect(runtimeModeExceeds("auto-accept-edits", "approval-required")).toBe(true);
    expect(runtimeModeExceeds("approval-required", "approval-required")).toBe(false);
  });

  it("says where the device is stricter, and nothing where it is not", () => {
    const access: HubAppAccess = { ...DEFAULT_HUB_APP_ACCESS, maxRuntimeMode: "full-access" };
    expect(
      hubAppNodeCeilingNote(access, node("a", { maxRuntimeMode: "auto", approvals: "device" })),
    ).toEqual({ runtimeMode: "auto", asksFirst: true });
    expect(hubAppNodeCeilingNote(access, node("a"))).toEqual({
      runtimeMode: null,
      asksFirst: false,
    });
    // An offline device's ceilings are not known.
    expect(
      hubAppNodeCeilingNote(
        access,
        node("a", { status: "offline", maxRuntimeMode: null, approvals: null }),
      ),
    ).toEqual({ runtimeMode: null, asksFirst: false });
    // Nothing to run, nothing to say.
    expect(
      hubAppNodeCeilingNote(
        { ...access, permissions: ["threads:read"] },
        node("a", { maxRuntimeMode: "auto", approvals: "device" }),
      ),
    ).toEqual({ runtimeMode: null, asksFirst: false });
  });
});

describe("an access in words", () => {
  const nodes = [node("a"), node("b"), node("c")];
  const text = (access: HubAppAccess) =>
    hubAppAccessSentences(access, nodes).map((sentence) => sentence.text);

  it("sums an app up in one line", () => {
    const two = setHubAppNodeScopeKind(DEFAULT_HUB_APP_ACCESS, "selected", nodes.slice(0, 2));
    expect(hubAppAccessSummary({ ...two, maxRuntimeMode: "full-access" }, nodes, label)).toEqual([
      "Runs threads",
      "2 of 3 devices",
      "full-access",
    ]);
    expect(
      hubAppAccessSummary({ ...DEFAULT_HUB_APP_ACCESS, approvals: "device" }, nodes, label),
    ).toEqual(["Runs threads", "All devices", "Asks you first"]);
    const reader = setHubAppNodeScopeKind(
      { ...NOTHING, permissions: ["threads:read"] },
      "selected",
      nodes.slice(0, 1),
    );
    expect(hubAppAccessSummary(reader, nodes, label)).toEqual(["Reads threads", "Device A"]);
  });

  it("says before Connect that nothing asks first", () => {
    expect(text(DEFAULT_HUB_APP_ACCESS)).toEqual([
      "Read your projects, threads and code changes",
      "Start threads and send messages without asking you first",
      "Threads change files on their own and ask you before anything else",
      "On all your devices, including ones you add later",
    ]);
  });

  it("says when the person is asked first", () => {
    expect(text({ ...DEFAULT_HUB_APP_ACCESS, approvals: "device" })).toContain(
      "Start threads and send messages, each after you approve it",
    );
  });

  it("marks full access as the one nothing stops, and only it", () => {
    for (const mode of runtimeModeOptions) {
      const sentences = hubAppAccessSentences(
        { ...DEFAULT_HUB_APP_ACCESS, maxRuntimeMode: mode },
        nodes,
      );
      const effect = sentences.find((sentence) => sentence.id === "mode")!;
      expect(effect.caution === true, mode).toBe(mode === "full-access");
      expect(effect.text.includes("without asking you"), mode).toBe(mode === "full-access");
    }
  });

  it("claims no thread rights for an app that only reads", () => {
    expect(text({ ...NOTHING, permissions: ["projects:read"] })).toEqual([
      "Read your projects",
      "On all your devices, including ones you add later",
    ]);
  });
});
