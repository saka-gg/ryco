import type {
  HubAppConnection,
  HubAppConnectionId,
  HubAppNode,
  HubAppsOverview,
  HubAppTokenCreateInput,
  HubAppTokenCreateResult,
  HubAppUpdateInput,
} from "@ryco/contracts/hub-apps";
import type { hubAppsMessages } from "@ryco/client-runtime/i18n/messages/hubApps";
import { EnvironmentId } from "@ryco/contracts";
import { useEffect } from "react";
import { create } from "zustand";

import type { Translator } from "../i18n";
import { createVisibilityAwarePoller } from "../lib/visibilityPolling";
import { webAppLifecycle } from "../platform/appLifecycle";
import type { AccountReadStatus } from "./accountIdentity";
import {
  expireHubAccountSession,
  readHubAccountId,
  subscribeHubAccount,
  useHubAccountId,
} from "./hubAccount";
import { hubAccountApi, HostedHubApiError } from "./hubAccountApi";
import { appEnvironmentId } from "./hubDirectory";

/** The words of `hubApps`, which every surface of connected apps speaks. */
export type HubAppsTranslator = Translator<typeof hubAppsMessages.source>;

/**
 * The account's connected apps (`docs/hub-apps.md`), as the Hub last answered.
 *
 * Beside the runtime's stores for the same reason the account profile is
 * (`accountIdentity.ts`): a plain re-fetchable projection with no secret in it.
 * `"unsupported"` is a Hub without connected apps; its surfaces say so or leave
 * the feature out, and never call it a failure.
 */
export interface HubAppsState {
  readonly accountId: string | null;
  readonly status: AccountReadStatus;
  readonly overview: HubAppsOverview | null;
}

const EMPTY: HubAppsState = { accountId: null, status: "idle", overview: null };

export const useHubAppsStore = create<HubAppsState>(() => EMPTY);

/**
 * Nodes this browser just turned connected apps on for. The node confirmed it,
 * and tells the Hub itself a moment later, so an overview read in between still
 * says `off`; showing that would undo the switch on screen.
 */
const turnedOnUntil = new Map<string, number>();
const TURNED_ON_GRACE_MS = 15_000;

/**
 * The Hub does not push a device's setting, and a device tells the Hub about a
 * change a moment after it made it. So a read that finds a device off right
 * after one of them may have changed (Turn on here, or the person coming back
 * from its settings) is followed by a few more, soon.
 */
const FOLLOW_UP_READS = 2;
const FOLLOW_UP_DELAY_MS = 3_000;
let followUpReads = 0;

function followUpDelayMs(): number | null {
  if (followUpReads === 0) return null;
  const nodes = useHubAppsStore.getState().overview?.nodes ?? [];
  if (turnedOnUntil.size === 0 && !nodes.some((node) => node.status === "off")) return null;
  followUpReads -= 1;
  return FOLLOW_UP_DELAY_MS;
}

/** Start from nothing whenever the signed-in account is not the cached one. */
function alignToAccount(): string | null {
  const accountId = readHubAccountId();
  if (useHubAppsStore.getState().accountId !== accountId) {
    turnedOnUntil.clear();
    useHubAppsStore.setState({ ...EMPTY, accountId });
  }
  return accountId;
}

subscribeHubAccount(() => {
  alignToAccount();
});

/** A result may only publish for the account that asked for it. */
function publish(accountId: string, patch: Partial<HubAppsState>): void {
  if (useHubAppsStore.getState().accountId !== accountId) return;
  if (readHubAccountId() !== accountId) return;
  useHubAppsStore.setState(patch);
}

/** Ends the session when the Hub says it is over. Whether it did. */
export async function expireHubSessionIfUnauthorized(error: unknown): Promise<boolean> {
  if (error instanceof HostedHubApiError && error.status === 401) {
    await expireHubAccountSession();
    return true;
  }
  return false;
}

/** The overview with each device under the id this app keeps it by. */
function asKeptHere(overview: HubAppsOverview): HubAppsOverview {
  return {
    ...overview,
    nodes: overview.nodes.map((node) => ({
      ...node,
      environmentId: appEnvironmentId(EnvironmentId.make(node.environmentId)),
    })),
  };
}

function withTurnedOnNodes(overview: HubAppsOverview): HubAppsOverview {
  if (turnedOnUntil.size === 0) return overview;
  return { ...overview, nodes: overview.nodes.map(asTurnedOn) };
}

/** The node as this browser knows it now: `on` while the Hub has yet to hear it. */
export function asTurnedOn(node: HubAppNode): HubAppNode {
  const until = turnedOnUntil.get(node.environmentId);
  if (until === undefined) return node;
  if (node.status !== "off" || Date.now() > until) {
    turnedOnUntil.delete(node.environmentId);
    return node;
  }
  return { ...node, status: "on" };
}

export function noteHubAppsTurnedOn(environmentId: EnvironmentId): void {
  turnedOnUntil.set(environmentId, Date.now() + TURNED_ON_GRACE_MS);
  const { overview } = useHubAppsStore.getState();
  if (overview) useHubAppsStore.setState({ overview: withTurnedOnNodes(overview) });
  followUpReads = FOLLOW_UP_READS;
  void readUntilHeard();
}

/** Ask until the Hub has heard of every device turned on here, or the follow-ups are used up. */
async function readUntilHeard(): Promise<void> {
  for (;;) {
    const delayMs = turnedOnUntil.size === 0 ? null : followUpDelayMs();
    if (delayMs === null) return;
    await new Promise((resolve) => globalThis.setTimeout(resolve, delayMs));
    await refreshHubApps();
  }
}

let overviewRead: Promise<void> | null = null;

export function refreshHubApps(): Promise<void> {
  const accountId = alignToAccount();
  if (accountId === null) return Promise.resolve();
  if (overviewRead) return overviewRead;
  if (useHubAppsStore.getState().status === "idle") {
    useHubAppsStore.setState({ status: "loading" });
  }
  const read = (async () => {
    try {
      const overview = await hubAccountApi.getHubApps();
      publish(
        accountId,
        overview === null
          ? { overview: null, status: "unsupported" }
          : { overview: withTurnedOnNodes(asKeptHere(overview)), status: "ready" },
      );
    } catch (error) {
      if (await expireHubSessionIfUnauthorized(error)) return;
      // A read that fails over a list the person can see keeps the list.
      publish(accountId, { status: "error" });
    }
  })().finally(() => {
    if (overviewRead === read) overviewRead = null;
  });
  overviewRead = read;
  return read;
}

/**
 * The connected apps, kept current while the surface is mounted and visible. An
 * app finishes its sign-in in another tab, so a page about apps asks again when
 * it is returned to and every `intervalMs` meanwhile.
 */
export function useHubApps(intervalMs: number): HubAppsState {
  const accountId = useHubAccountId();
  useEffect(() => {
    followUpReads = FOLLOW_UP_READS;
    // Before the poller's own subscription, so its read on return already counts.
    const unsubscribe = webAppLifecycle.subscribe((event) => {
      if (event !== "background") followUpReads = FOLLOW_UP_READS;
    });
    const poller = createVisibilityAwarePoller({
      lifecycle: webAppLifecycle,
      run: refreshHubApps,
      // Nothing to ask again on a Hub without the feature.
      resolveDelayMs: () =>
        useHubAppsStore.getState().status === "unsupported"
          ? false
          : (followUpDelayMs() ?? intervalMs),
      runImmediately: true,
    });
    return () => {
      unsubscribe();
      poller.stop();
    };
    // Again once the account is known, which in the desktop app is after the first render.
  }, [accountId, intervalMs]);
  return useHubAppsStore();
}

/** Why a change was not made: a `change.<failure>` message. */
export type HubAppsFailure = "sessionEnded" | "failed" | "gone" | "tooManyTokens";

export type HubAppsMutationResult<T = undefined> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: HubAppsFailure };

async function mutate<T>(
  change: () => Promise<T>,
  failures: Readonly<Record<string, HubAppsFailure>> = {},
): Promise<HubAppsMutationResult<T>> {
  try {
    return { ok: true, value: await change() };
  } catch (error) {
    if (await expireHubSessionIfUnauthorized(error)) {
      return { ok: false, failure: "sessionEnded" };
    }
    const code = error instanceof HostedHubApiError ? error.code : "unavailable";
    return { ok: false, failure: failures[code] ?? "failed" };
  }
}

const GONE = { not_found: "gone" } as const;

function replaceConnection(connection: HubAppConnection): void {
  const { overview } = useHubAppsStore.getState();
  if (!overview) return;
  const known = overview.connections.some(
    (entry) => entry.connectionId === connection.connectionId,
  );
  useHubAppsStore.setState({
    overview: {
      ...overview,
      connections: known
        ? overview.connections.map((entry) =>
            entry.connectionId === connection.connectionId ? connection : entry,
          )
        : [connection, ...overview.connections],
    },
  });
}

export async function saveHubApp(
  connectionId: HubAppConnectionId,
  change: HubAppUpdateInput,
): Promise<HubAppsMutationResult<HubAppConnection>> {
  const result = await mutate(() => hubAccountApi.updateHubApp(connectionId, change), GONE);
  if (result.ok) replaceConnection(result.value);
  return result;
}

export async function disconnectHubApp(
  connectionId: HubAppConnectionId,
): Promise<HubAppsMutationResult<void>> {
  const result = await mutate(async () => {
    try {
      await hubAccountApi.disconnectHubApp(connectionId);
    } catch (error) {
      // Already gone is the outcome that was asked for.
      if (!(error instanceof HostedHubApiError && error.status === 404)) throw error;
    }
  });
  const { overview } = useHubAppsStore.getState();
  if (result.ok && overview) {
    useHubAppsStore.setState({
      overview: {
        ...overview,
        connections: overview.connections.filter((entry) => entry.connectionId !== connectionId),
      },
    });
  }
  return result;
}

export async function createHubAppToken(
  input: HubAppTokenCreateInput,
): Promise<HubAppsMutationResult<HubAppTokenCreateResult>> {
  const result = await mutate(() => hubAccountApi.createHubAppToken(input), {
    rate_limited: "tooManyTokens",
  });
  if (result.ok) replaceConnection(result.value.connection);
  return result;
}

export function resetHubAppsForTests(): void {
  turnedOnUntil.clear();
  followUpReads = 0;
  overviewRead = null;
  useHubAppsStore.setState(EMPTY, true);
}
