import type { EnvironmentId } from "@ryco/contracts";
import { useCallback, useEffect, useMemo } from "react";
import { create } from "zustand";

import { readPrimaryEnvironmentDescriptor, usePrimaryEnvironmentId } from "../environments/primary";
import { useSavedEnvironmentRuntimeStore } from "../environments/runtime";
import { createVisibilityAwarePoller } from "../lib/visibilityPolling";
import { webAppLifecycle } from "../platform/appLifecycle";
import {
  readDesktopWorkspaceState,
  retainDesktopWorkspaceInteractiveScope,
  useDesktopWorkspaceState,
} from "../platform/desktopWorkspace";
import { expireHubAccountSession, readHubAccountId, subscribeHubAccount } from "./hubAccount";
import { hubAccountApi, HostedHubApiError } from "./hubAccountApi";
import { hubNodeUnreachable } from "./hubNodeCopy";
import {
  readRememberedHubAccount,
  rememberHubAccount,
  useRememberedHubAccount,
} from "./rememberedHubAccount";
import type { HostedHubNode } from "./types";

/**
 * `./hubDirectory` in the desktop app. Main keeps the machines this window
 * connects to; the directory itself (who is online, what may be managed) is
 * read here while a page shows it, by main's Hub session.
 */
type Hosted = typeof import("./hubDirectory");
type DirectoryState = ReturnType<Hosted["useHubDirectoryState"]>;

/** As often as the website's directory is read. */
const DIRECTORY_POLL_MS = 20_000;

const NO_NODES: ReadonlyArray<HostedHubNode> = [];

interface DesktopDirectory {
  readonly accountId: string | null;
  readonly nodes: ReadonlyArray<HostedHubNode>;
  readonly status: DirectoryState["status"];
}

const useDirectoryStore = create<DesktopDirectory>(() => ({
  accountId: null,
  nodes: [],
  status: "idle",
}));

/** Starts from the devices the app last saw on the account, or from none. */
function alignToAccount(): string | null {
  const accountId = readHubAccountId();
  if (useDirectoryStore.getState().accountId !== accountId) {
    const remembered = readRememberedHubAccount();
    const nodes = accountId !== null && remembered?.accountId === accountId ? remembered.nodes : [];
    useDirectoryStore.setState({ accountId, nodes, status: "idle" });
  }
  return accountId;
}
subscribeHubAccount(() => {
  alignToAccount();
});

interface ThisComputer {
  /** What the Hub knows this computer by. */
  readonly hubId: EnvironmentId | null;
  /** What its own server, and so its threads, go by. */
  readonly ownId: EnvironmentId | null;
}

const keptUnder = (environmentId: EnvironmentId, { hubId, ownId }: ThisComputer) =>
  environmentId === hubId ? (ownId ?? environmentId) : environmentId;

/**
 * The device as this app opens it: here is the native app it may ask for, and
 * one it is connected to directly is there, though the Hub does not reach it.
 */
const asShownHere = (
  node: HostedHubNode,
  computer: ThisComputer,
  reachedDirectly: boolean,
): HostedHubNode => ({
  ...node,
  ...(reachedDirectly && !node.presence.online
    ? { presence: { ...node.presence, online: true } }
    : {}),
  environmentId: keptUnder(node.environmentId, computer),
  ...(node.capabilities === undefined
    ? {}
    : { capabilities: { ...node.capabilities, nativeClientRequired: false } }),
});

let reading: Promise<void> | null = null;

export const refreshHubDirectory: Hosted["refreshHubDirectory"] = () => {
  const accountId = alignToAccount();
  if (accountId === null) return Promise.resolve();
  if (reading) return reading;
  const isCurrent = () =>
    useDirectoryStore.getState().accountId === accountId && readHubAccountId() === accountId;
  // What is shown stays usable while it is read again.
  if (useDirectoryStore.getState().status !== "ready") {
    useDirectoryStore.setState({ status: "loading" });
  }
  const read = (async () => {
    try {
      const nodes = await hubAccountApi.listNodes();
      if (!isCurrent()) return;
      useDirectoryStore.setState({ nodes, status: "ready" });
      rememberHubAccount(accountId, { nodes });
    } catch (error) {
      if (error instanceof HostedHubApiError && error.status === 401) {
        await expireHubAccountSession();
      }
      if (isCurrent()) useDirectoryStore.setState({ status: "stale" });
    }
  })().finally(() => {
    if (reading === read) reading = null;
  });
  reading = read;
  return read;
};

export const useHubDirectoryState: Hosted["useHubDirectoryState"] = () => {
  const read = useDirectoryStore();
  const { localEnvironmentId, machines, status: session } = useDesktopWorkspaceState();
  const remembered = useRememberedHubAccount();
  // Before main has restored its session, what the app last saw, still loading; without a
  // connection to the Hub, the same, as devices it cannot reach.
  const signedIn = read.accountId !== null;
  const nodes = signedIn ? read.nodes : (remembered?.nodes ?? NO_NODES);
  const status = signedIn ? read.status : session === "unavailable" ? "stale" : "loading";
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  useEffect(() => {
    const poller = createVisibilityAwarePoller({
      lifecycle: webAppLifecycle,
      run: refreshHubDirectory,
      resolveDelayMs: () => DIRECTORY_POLL_MS,
      runImmediately: true,
    });
    return () => poller.stop();
    // Again once main has said whose directory it is.
  }, [read.accountId]);
  // As text, so that the list changes with these devices and not with every report of main's.
  const offHub = machines
    .filter((machine) => machine.offHub === true)
    .map((machine) => machine.environmentId)
    .join(" ");
  const shown = useMemo(() => {
    const direct = new Set<string>(offHub.split(" "));
    return nodes.map((node) =>
      asShownHere(
        node,
        { hubId: localEnvironmentId, ownId: primaryEnvironmentId },
        direct.has(node.environmentId),
      ),
    );
  }, [localEnvironmentId, nodes, offHub, primaryEnvironmentId]);
  return useMemo(
    () => ({
      nodes: shown,
      status,
      browserStatus: "current",
      error: null,
      selection: "none",
      routeNotice: null,
      isOwner: shown.length === 0 || shown.some((node) => node.effectiveRole === "owner"),
    }),
    [shown, status],
  );
};

/** Home shows a chosen device in place; the desktop app has no cursor to move. */
export const useSelectHubNode: Hosted["useSelectHubNode"] = () =>
  useCallback(() => Promise.resolve(), []);

export const useThisDeviceId: Hosted["useThisDeviceId"] = () => usePrimaryEnvironmentId();

export const retainHubNode: Hosted["retainHubNode"] = (environmentId: EnvironmentId) =>
  retainDesktopWorkspaceInteractiveScope(environmentId);

export const appEnvironmentId: Hosted["appEnvironmentId"] = (hubEnvironmentId) =>
  keptUnder(hubEnvironmentId, {
    hubId: readDesktopWorkspaceState().localEnvironmentId,
    ownId: readPrimaryEnvironmentDescriptor()?.environmentId ?? null,
  });

const CONNECT_WAIT_MS = 20_000;

const isConnected = (environmentId: EnvironmentId) =>
  useSavedEnvironmentRuntimeStore.getState().byId[environmentId]?.connectionState === "connected";

export const awaitHubNodeSettings: Hosted["awaitHubNodeSettings"] = async ({
  environmentId,
  label,
}) => {
  if (environmentId === readPrimaryEnvironmentDescriptor()?.environmentId) return null;
  if (isConnected(environmentId)) return null;
  const connected = await new Promise<boolean>((resolve) => {
    const settle = (value: boolean) => {
      unsubscribe();
      globalThis.clearTimeout(timer);
      resolve(value);
    };
    const unsubscribe = useSavedEnvironmentRuntimeStore.subscribe(() => {
      if (isConnected(environmentId)) settle(true);
    });
    const timer = globalThis.setTimeout(() => settle(false), CONNECT_WAIT_MS);
  });
  return connected ? null : hubNodeUnreachable(label);
};

const DISCOVERED: ReturnType<Hosted["useHubThreadDiscovery"]> = {
  loadingLabel: null,
  failed: false,
  retry: () => undefined,
};
/** Main connects the machines and keeps their lists; nothing is discovered for home. */
export const useHubThreadDiscovery: Hosted["useHubThreadDiscovery"] = () => DISCOVERED;
