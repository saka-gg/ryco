import type { EnvironmentId } from "@ryco/contracts";
import { useCallback, useEffect, useMemo } from "react";
import { create } from "zustand";

import { usePrimaryEnvironmentId } from "../environments/primary";
import { createVisibilityAwarePoller } from "../lib/visibilityPolling";
import { webAppLifecycle } from "../platform/appLifecycle";
import {
  retainDesktopWorkspaceInteractiveScope,
  useDesktopWorkspaceState,
} from "../platform/desktopWorkspace";
import { expireHubAccountSession, readHubAccountId, subscribeHubAccount } from "./hubAccount";
import { hubAccountApi, HostedHubApiError } from "./hubAccountApi";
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

interface DesktopDirectory {
  readonly accountId: string | null;
  readonly nodes: ReadonlyArray<HostedHubNode>;
  readonly status: DirectoryState["status"];
}

const EMPTY: DesktopDirectory = { accountId: null, nodes: [], status: "idle" };
const useDirectoryStore = create<DesktopDirectory>(() => EMPTY);

function alignToAccount(): string | null {
  const accountId = readHubAccountId();
  if (useDirectoryStore.getState().accountId !== accountId) {
    useDirectoryStore.setState({ ...EMPTY, accountId });
  }
  return accountId;
}
subscribeHubAccount(() => {
  alignToAccount();
});

let reading: Promise<void> | null = null;

export const refreshHubDirectory: Hosted["refreshHubDirectory"] = () => {
  const accountId = alignToAccount();
  if (accountId === null) return Promise.resolve();
  if (reading) return reading;
  const isCurrent = () =>
    useDirectoryStore.getState().accountId === accountId && readHubAccountId() === accountId;
  if (useDirectoryStore.getState().nodes.length === 0) {
    useDirectoryStore.setState({ status: "loading" });
  }
  const read = (async () => {
    try {
      const nodes = await hubAccountApi.listNodes();
      if (isCurrent()) useDirectoryStore.setState({ nodes, status: "ready" });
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
  const { nodes, status } = useDirectoryStore();
  const { localEnvironmentId } = useDesktopWorkspaceState();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  useEffect(() => {
    const poller = createVisibilityAwarePoller({
      lifecycle: webAppLifecycle,
      run: refreshHubDirectory,
      resolveDelayMs: () => DIRECTORY_POLL_MS,
      runImmediately: true,
    });
    return () => poller.stop();
  }, []);
  // This computer's threads live under its own server's id, not the Hub's.
  const shown = useMemo(
    () =>
      primaryEnvironmentId === null || localEnvironmentId === null
        ? nodes
        : nodes.map((node) =>
            node.environmentId === localEnvironmentId
              ? { ...node, environmentId: primaryEnvironmentId }
              : node,
          ),
    [localEnvironmentId, nodes, primaryEnvironmentId],
  );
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

export const retainHubNode: Hosted["retainHubNode"] = (environmentId: EnvironmentId) =>
  retainDesktopWorkspaceInteractiveScope(environmentId);

/** The desktop app is the native one. */
export const hubNodeNeedsAnotherApp: Hosted["hubNodeNeedsAnotherApp"] = () => false;

const DISCOVERED: ReturnType<Hosted["useHubThreadDiscovery"]> = {
  loadingLabel: null,
  failed: false,
  retry: () => undefined,
};
/** Main connects the machines and keeps their lists; nothing is discovered for home. */
export const useHubThreadDiscovery: Hosted["useHubThreadDiscovery"] = () => DISCOVERED;
