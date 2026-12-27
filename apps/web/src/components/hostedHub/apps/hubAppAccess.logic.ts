// What a connected app may do, as decisions a node test can reach without a DOM: which permission
// needs which, how a choice of devices and projects changes, and the words that sum an access up.
// The wire shapes are `@ryco/contracts/hub-apps`; the rules the Hub and the node enforce are
// `docs/hub-apps.md`. Nothing here grants anything: it is what the person is about to choose.

import {
  DEFAULT_HUB_APP_ACCESS,
  HUB_APP_PERMISSIONS,
  type HubAppAccess,
  type HubAppNode,
  type HubAppPermission,
} from "@ryco/contracts/hub-apps";
import type { RuntimeMode } from "@ryco/contracts";

export interface HubAppPermissionPresentation {
  readonly permission: HubAppPermission;
  readonly label: string;
  readonly description: string;
}

/** The permissions in the order they build on each other, in plain words. */
export const HUB_APP_PERMISSION_PRESENTATION: ReadonlyArray<HubAppPermissionPresentation> = [
  {
    permission: "projects:read",
    label: "See projects",
    description: "Project names, and the agents and models each device offers.",
  },
  {
    permission: "threads:read",
    label: "Read threads",
    description: "List, read, search and wait for your threads.",
  },
  {
    permission: "changes:read",
    label: "Read code changes",
    description: "The code a thread added or removed.",
  },
  {
    permission: "threads:write",
    label: "Run threads",
    description: "Start threads, send messages, stop, rename and archive them.",
  },
  {
    permission: "projects:write",
    label: "Manage projects",
    description:
      "Add projects and change their name or default model. Adding one always asks you on the device.",
  },
];

/** What a permission is of no use without: a thread needs a project, a diff needs its thread. */
const NEEDS: Readonly<Record<HubAppPermission, ReadonlyArray<HubAppPermission>>> = {
  "projects:read": [],
  "threads:read": [],
  "changes:read": ["threads:read"],
  "threads:write": ["projects:read", "threads:read"],
  "projects:write": ["projects:read"],
};

function ordered(permissions: ReadonlySet<HubAppPermission>): ReadonlyArray<HubAppPermission> {
  return HUB_APP_PERMISSIONS.filter((permission) => permissions.has(permission));
}

/**
 * Turning a permission on turns on what it needs; turning one off turns off what needs it. The
 * switches therefore always show what the app can really do.
 */
export function setHubAppPermission(
  access: HubAppAccess,
  permission: HubAppPermission,
  allowed: boolean,
): HubAppAccess {
  const next = new Set(access.permissions);
  if (allowed) {
    next.add(permission);
    for (const needed of NEEDS[permission]) next.add(needed);
  } else {
    next.delete(permission);
    for (const other of HUB_APP_PERMISSIONS) {
      if (NEEDS[other].includes(permission)) next.delete(other);
    }
  }
  return { ...access, permissions: ordered(next) };
}

/**
 * What the connect page offers first: the access the app already has, else the default narrowed to
 * what the app asked for. A permission the default leaves out stays off until the person turns it
 * on, also when the app asked for it.
 */
export function initialHubAppAccess(input: {
  readonly existing: HubAppAccess | null;
  readonly requested: ReadonlyArray<HubAppPermission>;
}): HubAppAccess {
  if (input.existing) return input.existing;
  if (input.requested.length === 0) return DEFAULT_HUB_APP_ACCESS;
  const asked = new Set(input.requested);
  const offered = DEFAULT_HUB_APP_ACCESS.permissions.filter((permission) => asked.has(permission));
  return offered.reduce<HubAppAccess>(
    (access, permission) => setHubAppPermission(access, permission, true),
    { ...DEFAULT_HUB_APP_ACCESS, permissions: [] },
  );
}

/** Permissions the app asked for that this access does not give it. */
export function requestedButOff(
  access: HubAppAccess,
  requested: ReadonlyArray<HubAppPermission>,
): ReadonlySet<HubAppPermission> {
  return new Set(requested.filter((permission) => !access.permissions.includes(permission)));
}

// --- Devices and projects ---------------------------------------------------------------

/** Every device, or the ones picked now: a switch to picking starts from what the app has. */
export function setHubAppNodeScopeKind(
  access: HubAppAccess,
  kind: HubAppAccess["nodeScope"]["kind"],
  nodes: ReadonlyArray<HubAppNode>,
): HubAppAccess {
  if (kind === access.nodeScope.kind) return access;
  return {
    ...access,
    nodeScope:
      kind === "all"
        ? { kind: "all" }
        : { kind: "selected", nodeIds: nodes.map((node) => node.nodeId) },
  };
}

export function hubAppMayUseNode(access: HubAppAccess, nodeId: HubAppNode["nodeId"]): boolean {
  return access.nodeScope.kind === "all" || access.nodeScope.nodeIds.includes(nodeId);
}

export function setHubAppNodeSelected(
  access: HubAppAccess,
  nodeId: HubAppNode["nodeId"],
  selected: boolean,
): HubAppAccess {
  if (access.nodeScope.kind === "all") return access;
  const others = access.nodeScope.nodeIds.filter((id) => id !== nodeId);
  return {
    ...access,
    nodeScope: { kind: "selected", nodeIds: selected ? [...others, nodeId] : others },
  };
}

/** The projects the app is limited to on a device; `null`: every one of them. */
export function hubAppProjectLimit(
  access: HubAppAccess,
  nodeId: HubAppNode["nodeId"],
): ReadonlyArray<string> | null {
  return access.projectLimits.find((limit) => limit.nodeId === nodeId)?.projectIds ?? null;
}

export function setHubAppProjectLimit(
  access: HubAppAccess,
  nodeId: HubAppNode["nodeId"],
  projectIds: ReadonlyArray<string> | null,
): HubAppAccess {
  const others = access.projectLimits.filter((limit) => limit.nodeId !== nodeId);
  return {
    ...access,
    projectLimits: projectIds === null ? others : [...others, { nodeId, projectIds }],
  };
}

/** Whether any device the app may use lets apps in now, or will once it is online. */
export function anyDeviceTakesApps(
  access: HubAppAccess,
  nodes: ReadonlyArray<HubAppNode>,
): boolean {
  return nodes.some((node) => node.status === "on" && hubAppMayUseNode(access, node.nodeId));
}

/** Why the access cannot be saved as it stands, or `null` when it can. */
export function hubAppAccessIssue(access: HubAppAccess): string | null {
  if (access.permissions.length === 0) return "Allow at least one thing.";
  if (access.nodeScope.kind === "selected" && access.nodeScope.nodeIds.length === 0) {
    return "Pick at least one device.";
  }
  return null;
}

export function sameHubAppAccess(left: HubAppAccess, right: HubAppAccess): boolean {
  return JSON.stringify(canonicalAccess(left)) === JSON.stringify(canonicalAccess(right));
}

function canonicalAccess(access: HubAppAccess) {
  return [
    ordered(new Set(access.permissions)),
    access.maxRuntimeMode,
    access.approvals,
    access.nodeScope.kind === "all" ? "all" : access.nodeScope.nodeIds.toSorted(),
    access.projectLimits
      .map((limit) => [limit.nodeId, limit.projectIds.toSorted()] as const)
      .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  ];
}

// --- A device's own ceilings --------------------------------------------------------------

/** Least to most a thread may do without asking. */
const RUNTIME_MODE_ORDER: ReadonlyArray<RuntimeMode> = [
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
];

export function runtimeModeExceeds(mode: RuntimeMode, ceiling: RuntimeMode): boolean {
  return RUNTIME_MODE_ORDER.indexOf(mode) > RUNTIME_MODE_ORDER.indexOf(ceiling);
}

export interface HubAppNodeCeilingNote {
  /** The device runs threads with less than this access allows. */
  readonly runtimeMode: RuntimeMode | null;
  /** The device asks a person first although this access does not. */
  readonly asksFirst: boolean;
}

/** Where a device's own settings are stricter than the access. They always win. */
export function hubAppNodeCeilingNote(
  access: HubAppAccess,
  node: HubAppNode,
): HubAppNodeCeilingNote {
  const runsThreads = access.permissions.includes("threads:write");
  const changes = runsThreads || access.permissions.includes("projects:write");
  return {
    runtimeMode:
      runsThreads &&
      node.maxRuntimeMode !== null &&
      runtimeModeExceeds(access.maxRuntimeMode, node.maxRuntimeMode)
        ? node.maxRuntimeMode
        : null,
    asksFirst: changes && node.approvals === "device" && access.approvals === "none",
  };
}

// --- An access in a few words -------------------------------------------------------------

function devicesSummary(access: HubAppAccess, nodes: ReadonlyArray<HubAppNode>): string {
  if (access.nodeScope.kind === "all") return "All devices";
  const known = new Set(nodes.map((node) => node.nodeId));
  const picked = access.nodeScope.nodeIds.filter((id) => known.has(id));
  if (picked.length === 0) return "No devices";
  if (picked.length === 1) {
    return nodes.find((node) => node.nodeId === picked[0])?.label ?? "1 device";
  }
  return `${String(picked.length)} of ${String(nodes.length)} devices`;
}

function permissionSummary(access: HubAppAccess): string {
  const has = (permission: HubAppPermission) => access.permissions.includes(permission);
  if (has("threads:write"))
    return has("projects:write") ? "Runs threads, manages projects" : "Runs threads";
  if (has("projects:write")) return "Manages projects";
  if (has("threads:read") || has("changes:read")) return "Reads threads";
  if (has("projects:read")) return "Sees projects";
  return "No access";
}

/** "Runs threads · 2 of 3 devices · Full access", as parts for the caller to join. */
export function hubAppAccessSummary(
  access: HubAppAccess,
  nodes: ReadonlyArray<HubAppNode>,
  runtimeModeLabel: (mode: RuntimeMode) => string,
): ReadonlyArray<string> {
  const parts = [permissionSummary(access), devicesSummary(access, nodes)];
  if (access.permissions.includes("threads:write")) {
    parts.push(
      access.approvals === "device" ? "Asks you first" : runtimeModeLabel(access.maxRuntimeMode),
    );
  }
  return parts;
}

/**
 * What each mode lets a thread do, in full words. The mode's own label ("Auto") tells a person who
 * never used Ryco nothing, and this is where they decide.
 */
const RUNTIME_MODE_EFFECT: Readonly<Record<RuntimeMode, string>> = {
  "approval-required": "Threads ask you before they run commands or change files",
  "auto-accept-edits": "Threads change files on their own and ask you before anything else",
  auto: "Threads do routine things on their own and ask you before risky ones",
  "full-access": "Threads run any command and change any file on the device without asking you",
};

export interface HubAppAccessSentence {
  readonly id: "read" | "write" | "mode" | "manage" | "devices";
  readonly text: string;
  /** Nothing stops this once it is allowed. */
  readonly caution?: boolean;
}

/** The same access as the short list a person reads before they press Connect. */
export function hubAppAccessSentences(
  access: HubAppAccess,
  nodes: ReadonlyArray<HubAppNode>,
): ReadonlyArray<HubAppAccessSentence> {
  const has = (permission: HubAppPermission) => access.permissions.includes(permission);
  const sentences: HubAppAccessSentence[] = [];
  const readable = [
    has("projects:read") ? "projects" : null,
    has("threads:read") ? "threads" : null,
    has("changes:read") ? "code changes" : null,
  ].filter((entry): entry is string => entry !== null);
  if (readable.length > 0) {
    const last = readable.at(-1)!;
    sentences.push({
      id: "read",
      text: `Read your ${
        readable.length === 1 ? last : `${readable.slice(0, -1).join(", ")} and ${last}`
      }`,
    });
  }
  if (has("threads:write")) {
    sentences.push(
      {
        id: "write",
        text:
          access.approvals === "device"
            ? "Start threads and send messages, each after you approve it"
            : "Start threads and send messages without asking you first",
      },
      {
        id: "mode",
        text: RUNTIME_MODE_EFFECT[access.maxRuntimeMode],
        ...(access.maxRuntimeMode === "full-access" ? { caution: true } : {}),
      },
    );
  }
  if (has("projects:write")) {
    sentences.push({
      id: "manage",
      text: "Change your projects' names and default models. Adding one always asks you",
    });
  }
  sentences.push({
    id: "devices",
    text:
      access.nodeScope.kind === "all"
        ? "On all your devices, including ones you add later"
        : `On ${devicesSummary(access, nodes)}`,
  });
  return sentences;
}
