import type { EnvironmentId } from "@ryco/contracts";
import { hubLinkedDirectAccessDue, type HubLinkOutcome } from "@ryco/client-runtime/connection";

import { listLinkedDirectRecords } from "../environments/runtime/catalog";
import {
  getClientSettingsHydratedSnapshot,
  getClientSettingsSnapshot,
} from "../hooks/clientSettingsStore";

/**
 * Hub-linked direct access on Desktop
 * (`docs/superpowers/specs/2026-10-14-hub-linked-direct-access-design.md`).
 *
 * Desktop links each Hub machine it is connected to by itself, unless the
 * person said to reach that one only through the Hub: the machine issues a
 * one-time code over the trusted relay channel Desktop already holds, Desktop
 * checks which of its direct addresses answers as that machine and proves it
 * holds the identity key the relay channel verified, and saves the connection,
 * with no pairing link and no approval on the machine. A linked connection is
 * renewed through the relay once the link has aged, and its addresses are read
 * again whenever the relay connects or the network changes.
 *
 * The link is a route of the Hub machine, not a second environment: the
 * machine keeps its Hub id, and each connection attempt takes the linked
 * address when it answers as the machine (`desktopHubLinkedRoutes.ts`).
 * Renewing it rewrites the stored address and bearer in place.
 */

export type DesktopHubLinkOutcome = HubLinkOutcome;

/** After an automatic link that did not come about, the next one waits at least this long. */
const AUTOMATIC_LINK_RETRY_MS = 15 * 60 * 1000;
/** A new relay connection or another network is worth asking again, but not in a burst. */
const FRESH_RETRY_MS = 30 * 1000;

const inFlight = new Map<EnvironmentId, Promise<DesktopHubLinkOutcome>>();
const lastAutomaticAttemptAt = new Map<EnvironmentId, number>();
const lastRefreshAt = new Map<EnvironmentId, number>();

/** Bumped by every forget: a link that started before it saves nothing. */
let forgetEpoch = 0;

/** The link itself loads on first use: Desktop's workspace state, and so boot, imports this module. */
const link = (machine: { readonly environmentId: EnvironmentId; readonly label: string }) => {
  const epoch = forgetEpoch;
  return import("./desktopHubLinkedDirectLink").then((module) =>
    module.linkDesktopMachine(machine, () => forgetEpoch === epoch),
  );
};

/**
 * Before links are forgotten (Remove direct access, Hub sign-out): links still
 * being made save nothing now, and the ones that already saved are done.
 * Returns the step to take once the forget has run, so a renewal that started
 * meanwhile saves nothing either.
 */
export async function haltDesktopLinking(): Promise<() => void> {
  forgetEpoch += 1;
  await Promise.allSettled([...inFlight.values()]);
  return () => {
    forgetEpoch += 1;
  };
}

/** One link per machine at a time; a second request joins the first. */
function linkOnce(machine: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}): Promise<DesktopHubLinkOutcome> {
  const running = inFlight.get(machine.environmentId);
  if (running) return running;
  const attempt = link(machine).finally(() => {
    if (inFlight.get(machine.environmentId) === attempt) inFlight.delete(machine.environmentId);
  });
  inFlight.set(machine.environmentId, attempt);
  return attempt;
}

/** Whether the person has this machine reached only through the Hub. */
export function isDesktopMachineHubOnly(hubEnvironmentId: EnvironmentId): boolean {
  return getClientSettingsSnapshot().hubOnlyEnvironmentIds?.includes(hubEnvironmentId) === true;
}

async function setHubOnly(hubEnvironmentId: EnvironmentId, hubOnly: boolean): Promise<void> {
  if (isDesktopMachineHubOnly(hubEnvironmentId) === hubOnly) return;
  const { persistClientSettingsUpdate } = await import("../hooks/useSettings");
  const others = (getClientSettingsSnapshot().hubOnlyEnvironmentIds ?? []).filter(
    (id) => id !== hubEnvironmentId,
  );
  await persistClientSettingsUpdate({
    hubOnlyEnvironmentIds: hubOnly ? [...others, hubEnvironmentId] : others,
  });
}

/** The owner turned direct connections on. Rejects with the reason when the machine refuses. */
export async function linkDesktopMachineDirectAccess(machine: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}): Promise<DesktopHubLinkOutcome> {
  await setHubOnly(machine.environmentId, false);
  return linkOnce(machine);
}

/**
 * The owner turned direct connections off: the machine is reached only through
 * the Hub, so the link and its bearer go and no new one is made.
 */
export async function unlinkDesktopMachineDirectAccess(
  hubEnvironmentId: EnvironmentId,
): Promise<void> {
  await setHubOnly(hubEnvironmentId, true);
  const { forgetDesktopHubLinkedDirectAccess } = await import("./desktopHubLinkedRoutes");
  await forgetDesktopHubLinkedDirectAccess(hubEnvironmentId);
}

/** The direct environment linked to a Hub machine, if any. */
export function readDesktopMachineDirectLink(hubEnvironmentId: EnvironmentId) {
  return (
    listLinkedDirectRecords().find(
      (record) => record.hubLink?.hubEnvironmentId === hubEnvironmentId,
    ) ?? null
  );
}

/**
 * While Desktop is connected to a Hub machine over the relay: make its link,
 * renew one that has aged, or bring a link's addresses up to date. Failures
 * wait before the next time and are never the person's to handle: the relay
 * carries the machine meanwhile.
 */
export function keepDesktopMachineDirectAccess(
  machine: {
    readonly environmentId: EnvironmentId;
    readonly label: string;
  },
  options?: {
    /** The node refused the link's bearer or its proof: renew whatever its age. */
    readonly force?: boolean;
    /** The relay just connected, or this computer is on another network. */
    readonly fresh?: boolean;
  },
): void {
  // Until the settings are read, "only through the Hub" is not known.
  if (!getClientSettingsHydratedSnapshot() || isDesktopMachineHubOnly(machine.environmentId)) {
    return;
  }
  const nowMs = Date.now();
  const waited = (since: ReadonlyMap<EnvironmentId, number>, ms: number) =>
    nowMs - (since.get(machine.environmentId) ?? Number.NEGATIVE_INFINITY) >= ms;
  const linked = readDesktopMachineDirectLink(machine.environmentId);
  if (
    options?.force === true ||
    hubLinkedDirectAccessDue({
      hubEnvironmentId: machine.environmentId,
      records: listLinkedDirectRecords(),
      nowMs,
    })
  ) {
    const retryMs = options?.fresh === true ? FRESH_RETRY_MS : AUTOMATIC_LINK_RETRY_MS;
    if (!waited(lastAutomaticAttemptAt, retryMs)) return;
    lastAutomaticAttemptAt.set(machine.environmentId, nowMs);
    void linkOnce(machine).catch(() => undefined);
    return;
  }
  if (linked === null || options?.fresh !== true || !waited(lastRefreshAt, FRESH_RETRY_MS)) return;
  lastRefreshAt.set(machine.environmentId, nowMs);
  const epoch = forgetEpoch;
  void import("./desktopHubLinkedDirectLink")
    .then((module) =>
      module.refreshDesktopMachineAddresses(machine, linked, () => forgetEpoch === epoch),
    )
    .then(async (changed) => {
      if (!changed) return;
      const { requestDesktopHubRouteCheck } = await import("./desktopHubLinkedRoutes");
      requestDesktopHubRouteCheck(machine.environmentId);
    })
    .catch(() => undefined);
}
