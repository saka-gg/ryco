// What a connected app may do, as decisions a node test can reach without a DOM: which permission
// needs which, how a choice of devices and projects changes, and the words that sum an access up.
// The wire shapes are `@ryco/contracts/hub-apps`; the rules the Hub and the node enforce are
// `docs/hub-apps.md`. Nothing here grants anything: it is what the person is about to choose.

import {
  DEFAULT_HUB_APP_ACCESS,
  HUB_APP_LATER_PERMISSIONS,
  HUB_APP_PERMISSIONS,
  type HubAppAccess,
  type HubAppNode,
  type HubAppLaterPermission,
  type HubAppPermission,
} from "@ryco/contracts/hub-apps";
import type { RuntimeMode } from "@ryco/contracts";

import type { HubAppsTranslator } from "../../../hostedHub/hubApps";

/** What a permission is of no use without: a thread needs a project, a diff needs its thread. */
const NEEDS: Readonly<Record<HubAppPermission, ReadonlyArray<HubAppPermission>>> = {
  "projects:read": [],
  "threads:read": [],
  "changes:read": ["threads:read"],
  "threads:write": ["projects:read", "threads:read"],
  "projects:write": ["projects:read"],
};

/** The same for the permissions that came later and travel apart (`morePermissions`). */
const LATER_NEEDS: Readonly<Record<HubAppLaterPermission, HubAppPermission>> = {
  "queue:write": "threads:write",
  "commands:run": "threads:write",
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
  const permissions = ordered(next);
  return withMorePermissions({ ...access, permissions }, (later) =>
    HUB_APP_LATER_PERMISSIONS.every(
      (known) => known !== later || permissions.includes(LATER_NEEDS[known]),
    ),
  );
}

/** Keeps what `keep` says, and everything this client does not know: that is not its to drop. */
function withMorePermissions(access: HubAppAccess, keep: (later: string) => boolean): HubAppAccess {
  return access.morePermissions === undefined
    ? access
    : { ...access, morePermissions: access.morePermissions.filter(keep) };
}

export function hasHubAppLaterPermission(
  access: HubAppAccess,
  permission: HubAppLaterPermission,
): boolean {
  return access.morePermissions?.includes(permission) === true;
}

export function setHubAppLaterPermission(
  access: HubAppAccess,
  permission: HubAppLaterPermission,
  allowed: boolean,
): HubAppAccess {
  const others = (access.morePermissions ?? []).filter((other) => other !== permission);
  return allowed
    ? {
        ...setHubAppPermission(access, LATER_NEEDS[permission], true),
        morePermissions: [...others, permission],
      }
    : { ...access, morePermissions: others };
}

/** The later permissions a person can decide on here: the Hub gives them and this client knows them. */
export function offeredLaterPermissions(
  given: ReadonlyArray<string> | undefined,
): ReadonlyArray<HubAppLaterPermission> {
  return HUB_APP_LATER_PERMISSIONS.filter((permission) => given?.includes(permission) === true);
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
export function hubAppAccessIssue(t: HubAppsTranslator, access: HubAppAccess): string | null {
  if (access.permissions.length === 0) return t("access.issue.permissions");
  if (access.nodeScope.kind === "selected" && access.nodeScope.nodeIds.length === 0) {
    return t("access.issue.devices");
  }
  return null;
}

export function sameHubAppAccess(left: HubAppAccess, right: HubAppAccess): boolean {
  return JSON.stringify(canonicalAccess(left)) === JSON.stringify(canonicalAccess(right));
}

function canonicalAccess(access: HubAppAccess) {
  return [
    ordered(new Set(access.permissions)),
    (access.morePermissions ?? []).toSorted(),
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

/** Names in a sentence: "a", "a and b", "a, b and c". */
export function listInSentence(t: HubAppsTranslator, names: ReadonlyArray<string>): string {
  const last = names.at(-1) ?? "";
  return names.length < 2
    ? last
    : t("common.listAnd", { items: names.slice(0, -1).join(", "), last });
}

/** The picked devices the account has; `null`: every device. */
function pickedNodes(
  access: HubAppAccess,
  nodes: ReadonlyArray<HubAppNode>,
): ReadonlyArray<HubAppNode> | null {
  return access.nodeScope.kind === "all"
    ? null
    : nodes.filter((node) => hubAppMayUseNode(access, node.nodeId));
}

function devicesSummary(
  t: HubAppsTranslator,
  access: HubAppAccess,
  nodes: ReadonlyArray<HubAppNode>,
): string {
  const picked = pickedNodes(access, nodes);
  if (picked === null) return t("summary.allDevices");
  if (picked.length === 0) return t("summary.noDevices");
  if (picked.length === 1) return picked[0]!.label;
  return t("summary.someDevices", { count: picked.length, total: nodes.length });
}

function permissionSummary(t: HubAppsTranslator, access: HubAppAccess): string {
  const has = (permission: HubAppPermission) => access.permissions.includes(permission);
  if (has("threads:write")) {
    return t(has("projects:write") ? "summary.runsAndManages" : "summary.runs");
  }
  if (has("projects:write")) return t("summary.manages");
  if (has("threads:read") || has("changes:read")) return t("summary.reads");
  if (has("projects:read")) return t("summary.sees");
  return t("summary.nothing");
}

/** "Runs threads · 2 of 3 devices · Full access", as parts for the caller to join. */
export function hubAppAccessSummary(
  t: HubAppsTranslator,
  access: HubAppAccess,
  nodes: ReadonlyArray<HubAppNode>,
): ReadonlyArray<string> {
  const parts = [permissionSummary(t, access), devicesSummary(t, access, nodes)];
  if (access.permissions.includes("threads:write")) {
    parts.push(
      access.approvals === "device"
        ? t("summary.asksFirst")
        : t(`mode.${access.maxRuntimeMode}.label`),
    );
  }
  return parts;
}

export interface HubAppAccessSentence {
  readonly id: "read" | "write" | "mode" | "queue" | "commands" | "manage" | "devices";
  readonly text: string;
  /** Nothing stops this once it is allowed. */
  readonly caution?: boolean;
}

function devicesSentence(
  t: HubAppsTranslator,
  access: HubAppAccess,
  nodes: ReadonlyArray<HubAppNode>,
): string {
  const picked = pickedNodes(access, nodes);
  if (picked === null) return t("may.allDevices");
  if (picked.length === 0) return t("may.noDevices");
  if (picked.length === 1) return t("may.oneDevice", { device: picked[0]!.label });
  return t("may.someDevices", { count: picked.length, total: nodes.length });
}

/**
 * The same access as the short list a person reads before they press Connect. What a mode lets a
 * thread do is said in full there (`may.mode.*`): its own label ("Auto") tells a person who never
 * used Ryco nothing, and this is where they decide.
 */
export function hubAppAccessSentences(
  t: HubAppsTranslator,
  access: HubAppAccess,
  nodes: ReadonlyArray<HubAppNode>,
): ReadonlyArray<HubAppAccessSentence> {
  const has = (permission: HubAppPermission) => access.permissions.includes(permission);
  const sentences: HubAppAccessSentence[] = [];
  const readable = (["projects:read", "threads:read", "changes:read"] as const).filter(has);
  if (readable.length > 0) {
    const things = listInSentence(
      t,
      readable.map((permission) => t(`may.read.${permission}`)),
    );
    sentences.push({ id: "read", text: t("may.read", { things }) });
  }
  if (has("threads:write")) {
    sentences.push(
      { id: "write", text: t(`may.write.${access.approvals}`) },
      {
        id: "mode",
        text: t(`may.mode.${access.maxRuntimeMode}`),
        ...(access.maxRuntimeMode === "full-access" ? { caution: true } : {}),
      },
    );
  }
  if (hasHubAppLaterPermission(access, "queue:write")) {
    sentences.push({ id: "queue", text: t("may.queue") });
  }
  if (hasHubAppLaterPermission(access, "commands:run")) {
    sentences.push({ id: "commands", text: t("may.commands"), caution: true });
  }
  if (has("projects:write")) sentences.push({ id: "manage", text: t("may.manage") });
  sentences.push({ id: "devices", text: devicesSentence(t, access, nodes) });
  return sentences;
}
