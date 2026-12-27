import type {
  Project,
  SidebarThreadOrStub,
  SidebarThreadSummary,
} from "@ryco/client-runtime/state/threads";
import { EnvironmentId, ProjectId, ThreadId, TurnId } from "@ryco/contracts";
import {
  DEFAULT_HUB_APP_ACCESS,
  type HubAppAccess,
  type HubAppNode,
  type HubAppsOverview,
} from "@ryco/contracts/hub-apps";
import { RelayNodeId } from "@ryco/contracts/relay";
import { describe, expect, it } from "vite-plus/test";

import type { HostedHubNode } from "../../../hostedHub/types";
import {
  activityOf,
  deviceActivityByEnvironment,
  environmentsAskedLately,
  homeGreeting,
  homeStateLine,
  homeThreadRows,
} from "./hubHome.logic";

const NOW = Date.UTC(2026, 11, 27, 12);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const at = (agoMs: number) => new Date(NOW - agoMs).toISOString();

const laptop = EnvironmentId.make("env_laptop");
const server = EnvironmentId.make("env_server");

function node(environmentId: EnvironmentId, patch: Partial<HostedHubNode> = {}): HostedHubNode {
  return {
    id: `node_${environmentId.slice(4).padEnd(22, "x")}`,
    environmentId,
    label: environmentId === laptop ? "Laptop" : "Server",
    platformOs: "linux",
    platformArch: "x64",
    clientVersion: "1.0.0",
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1,
    revokedAt: null,
    revocationReasonCode: null,
    grant: { id: "grant_1", role: "owner" },
    effectiveRole: "owner",
    presence: { online: true, lastHeartbeatAt: NOW },
    ...patch,
  } as HostedHubNode;
}

type State = "working" | "waiting" | "rest";

function thread(
  id: string,
  state: State,
  agoMs: number,
  patch: Partial<SidebarThreadSummary> = {},
): SidebarThreadSummary {
  return {
    id: ThreadId.make(id),
    environmentId: laptop,
    projectId: ProjectId.make("project"),
    title: `Thread ${id}`,
    interactionMode: "default",
    session: null,
    createdAt: at(agoMs + DAY),
    archivedAt: null,
    latestTurn:
      state === "working"
        ? {
            turnId: TurnId.make("turn"),
            state: "running",
            requestedAt: at(agoMs),
            startedAt: at(agoMs),
            completedAt: null,
            assistantMessageId: null,
          }
        : null,
    branch: null,
    worktreePath: null,
    latestUserMessageAt: at(agoMs),
    hasPendingApprovals: state === "waiting",
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    ...patch,
  } as SidebarThreadSummary;
}

const project = {
  id: ProjectId.make("project"),
  environmentId: laptop,
  name: "Storefront",
  cwd: "/work/storefront",
  defaultModelSelection: null,
  scripts: [],
} as Project;

const rows = (threads: ReadonlyArray<SidebarThreadOrStub>, nodes = [node(laptop), node(server)]) =>
  homeThreadRows({ threads, projects: [project], nodes, limit: 5, nowMs: NOW });

describe("device activity", () => {
  it("counts what runs and what waits, and opens the latest of each", () => {
    const counts = deviceActivityByEnvironment(
      [
        thread("old", "waiting", 30 * MINUTE),
        thread("new", "waiting", MINUTE),
        thread("busy", "working", MINUTE),
        thread("rest", "rest", MINUTE),
      ],
      [node(laptop)],
    );
    expect(activityOf(counts, laptop)).toEqual({
      working: 1,
      waiting: 2,
      workingThread: { environmentId: laptop, threadId: "busy" },
      waitingThread: { environmentId: laptop, threadId: "new" },
    });
    expect(activityOf(counts, server).working).toBe(0);
  });

  // What an offline or revoked device was doing when it was last seen says nothing about now.
  it("states nothing for a device that is not there", () => {
    const threads = [thread("busy", "working", MINUTE)];
    for (const gone of [
      node(laptop, { presence: { online: false, lastHeartbeatAt: null } }),
      node(laptop, { revokedAt: 5 }),
    ]) {
      const counts = deviceActivityByEnvironment(threads, [gone]);
      expect(counts.size).toBe(0);
      expect(homeStateLine([gone], counts)).toBe("No devices online");
    }
  });

  it("sums the account up in one line", () => {
    const counts = deviceActivityByEnvironment(
      [
        thread("busy", "working", MINUTE),
        thread("other", "working", MINUTE, { environmentId: server }),
        thread("ask", "waiting", MINUTE),
      ],
      [node(laptop), node(server)],
    );
    expect(homeStateLine([node(laptop), node(server)], counts)).toBe(
      "2 devices online · 2 threads working · 1 waiting for you",
    );
    // What an app asked for waits for the person like a thread does.
    expect(homeStateLine([node(laptop)], counts, 2)).toContain("3 waiting for you");
    expect(homeStateLine([node(laptop)], new Map())).toBe("1 device online");
  });
});

describe("devices an app may be waiting on", () => {
  const overview = (
    connection: { readonly lastUsedAt: number | null; readonly access?: Partial<HubAppAccess> },
    patch: Partial<HubAppNode> = {},
  ): HubAppsOverview => ({
    protocolVersion: 1,
    mcpUrl: "https://hub.example.com/mcp",
    connections: [
      {
        connectionId: `hac_${"a".repeat(22)}`,
        name: "Claude",
        kind: "oauth",
        client: null,
        access: { ...DEFAULT_HUB_APP_ACCESS, ...connection.access },
        createdAt: 1,
        updatedAt: 1,
        lastUsedAt: connection.lastUsedAt,
        expiresAt: null,
      },
    ],
    nodes: [
      {
        nodeId: RelayNodeId.make(`node_${"a".repeat(22)}`),
        environmentId: laptop,
        label: "Laptop",
        role: "owner",
        status: "on",
        maxRuntimeMode: "full-access",
        approvals: "none",
        ...patch,
      },
    ],
  });
  const asked = (value: HubAppsOverview | null) => environmentsAskedLately(value, [laptop], NOW);
  const recently = NOW - 5 * MINUTE;

  it("names those an app that asks first used in the last minutes", () => {
    expect(asked(overview({ lastUsedAt: recently, access: { approvals: "device" } }))).toEqual([
      laptop,
    ]);
    expect(asked(overview({ lastUsedAt: recently }, { approvals: "device" }))).toEqual([laptop]);
    // Adding a project always waits.
    expect(
      asked(
        overview({
          lastUsedAt: recently,
          access: { permissions: ["projects:read", "projects:write"] },
        }),
      ),
    ).toEqual([laptop]);
  });

  // Home opens a connection for these, so everything else must stay out.
  it("names no other", () => {
    const asksFirst = { approvals: "device" } as const;
    expect(asked(null)).toEqual([]);
    expect(asked(overview({ lastUsedAt: null, access: asksFirst }))).toEqual([]);
    expect(asked(overview({ lastUsedAt: NOW - DAY, access: asksFirst }))).toEqual([]);
    expect(asked(overview({ lastUsedAt: recently }))).toEqual([]);
    expect(asked(overview({ lastUsedAt: recently, access: asksFirst }, { status: "off" }))).toEqual(
      [],
    );
    expect(
      asked(
        overview({
          lastUsedAt: recently,
          access: { ...asksFirst, nodeScope: { kind: "selected", nodeIds: [] } },
        }),
      ),
    ).toEqual([]);
    expect(
      asked(
        overview({ lastUsedAt: recently, access: { ...asksFirst, permissions: ["threads:read"] } }),
      ),
    ).toEqual([]);
  });
});

describe("threads worth continuing", () => {
  it("puts what waits for the person first, then what runs, then the most recent", () => {
    expect(
      rows([
        thread("recent", "rest", MINUTE),
        thread("older", "rest", 3 * DAY),
        thread("busy", "working", 2 * DAY),
        thread("ask", "waiting", 4 * DAY),
      ]).map((row) => row.threadId),
    ).toEqual(["ask", "busy", "recent", "older"]);
  });

  it("names the project and the device", () => {
    const [row] = rows([thread("one", "rest", MINUTE)]);
    expect(row).toMatchObject({ projectLabel: "Storefront", deviceLabel: "Laptop" });
  });

  it("leaves out archived, hidden, snoozed and delegated threads, but not a delegated one that asks", () => {
    const delegated = {
      lineage: {
        parentThreadId: ThreadId.make("parent"),
        rootThreadId: ThreadId.make("parent"),
        relationship: "delegated",
      },
    };
    expect(
      rows([
        thread("archived", "rest", MINUTE, { archivedAt: at(0) }),
        thread("hidden", "rest", MINUTE, { hiddenAt: at(0) }),
        thread("snoozed", "rest", MINUTE, { snoozedUntil: at(-DAY) }),
        thread("woke", "rest", MINUTE, { snoozedUntil: at(DAY) }),
        thread("child", "working", MINUTE, delegated),
        thread("child-asks", "waiting", MINUTE, delegated),
        thread("fork", "rest", 2 * MINUTE, {
          lineage: { ...delegated.lineage, relationship: "forked" },
        }),
      ]).map((row) => row.threadId),
    ).toEqual(["child-asks", "woke", "fork"]);
  });

  it("shows an offline device's thread as last known, behind the live ones", () => {
    const offline = node(server, { presence: { online: false, lastHeartbeatAt: null } });
    const result = rows(
      [
        thread("there", "waiting", MINUTE, { environmentId: server }),
        thread("here", "working", DAY),
      ],
      [node(laptop), offline],
    );
    expect(result.map((row) => [row.threadId, row.offline])).toEqual([
      ["here", false],
      ["there", true],
    ]);
  });

  it("shows nothing of a device the account lost, and only the open device's when asked", () => {
    const threads = [
      thread("here", "rest", MINUTE),
      thread("there", "rest", MINUTE, { environmentId: server }),
    ];
    expect(rows(threads, [node(laptop), node(server, { revokedAt: 1 })])).toHaveLength(1);
    expect(
      homeThreadRows({
        threads,
        projects: [],
        nodes: [node(laptop), node(server)],
        environmentId: server,
        limit: 5,
        nowMs: NOW,
      }).map((row) => row.threadId),
    ).toEqual(["there"]);
  });
});

describe("home wording", () => {
  it("greets by the hour", () => {
    expect([5, 11, 12, 17, 18, 23, 0, 4].map(homeGreeting)).toEqual([
      "Good morning",
      "Good morning",
      "Good afternoon",
      "Good afternoon",
      "Good evening",
      "Good evening",
      "Good evening",
      "Good evening",
    ]);
  });
});
