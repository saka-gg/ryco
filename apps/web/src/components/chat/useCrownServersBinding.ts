import {
  describeThreadLocalServerStopFailure,
  watchThreadLocalServers,
} from "@ryco/client-runtime/rpc/threadLocalServers";
import {
  type EnvironmentId,
  type ServerConfig,
  type ThreadId,
  type ThreadLocalServer,
  type ThreadLocalServerList,
  WS_METHODS,
} from "@ryco/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";

import { type NodePortPageTarget, resolveNodePortPageTarget } from "~/browser/browserMode";
import { openProjectBrowserPage } from "~/browser/openProjectBrowserPage";
import {
  isDesktopOwnBackend,
  useBrowserMode,
  usePreviewForwarding,
} from "~/browser/useBrowserMode";
import { readEnvironmentApi } from "~/environmentApi";
import { isPrimaryLoopbackHostname } from "~/environments/primary";
import { getEnvironmentHttpBaseUrl } from "~/environments/runtime";
import { readHostedRpcCapability, useHostedRpcCapability } from "~/hostedHub/capabilities";
import { useDocumentVisible } from "~/hooks/useDocumentVisible";
import { useEnvironmentServerConfigSelector } from "~/hooks/useChatsAvailability";
import { openExternalLink } from "~/lib/openExternalLink";

import { stackedThreadToast, toastManager } from "../ui/toast";
import type { CrownServersBinding } from "../overview/crown/crownTypes";
import { serverDisplayName } from "../overview/crown/details/ServersDetail";
import { errorMessage } from "~/lib/errorMessage";

const NO_SERVERS: ReadonlyArray<ThreadLocalServer> = [];
const NOT_STOPPING: ReadonlySet<number> = new Set();

const selectListsThreadServers = (config: ServerConfig | null) =>
  config?.environment.capabilities.threadLocalServers === true;
const selectStopsThreadServers = (config: ServerConfig | null) =>
  config?.environment.capabilities.threadLocalServerStop === true;
const selectNodeLabel = (config: ServerConfig | null) => config?.environment.label ?? null;

/** Desktop forwarding for thread servers, loaded with the first Open that forwards. */
const loadThreadServerForwards = () => import("~/browser/threadServerForwards");

/** Whether this client reaches the node over loopback, so its `localhost` is this computer's. */
function nodeIsThisComputer(environmentId: EnvironmentId): boolean {
  try {
    const url = getEnvironmentHttpBaseUrl(environmentId);
    return url !== null && isPrimaryLoopbackHostname(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * The crown's Servers section for one thread: the servers its agents and terminals started, from
 * `threads.subscribeLocalServers`, followed only while the crown is open and the page visible, on
 * nodes that list them and for roles that may. Undefined when the section cannot show.
 *
 * In the desktop app, a remote node's server opens through a port forward to this computer
 * (`threadServerForwards.ts`): in the desktop app's own tabs when the workspace has a Browser
 * panel, else in the system browser, and the page loads as if it ran here. A forward that cannot
 * be made says why in a toast instead of opening a blank page.
 *
 * Otherwise `openInBrowserPanel` is set when the thread's workspace has a Browser panel. Open
 * then puts the page in a panel tab for the workspace (`cwd`) whose `localhost` is the node: the
 * node's tabs, the desktop app's own tabs on its own backend, or the frame when this client runs
 * on the node (`resolveNodePortPageTarget`), and shows that panel. Otherwise it opens the system
 * browser.
 */
export function useCrownServersBinding(input: {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
  readonly cwd: string | null;
  readonly enabled: boolean;
  readonly openInBrowserPanel: (() => void) | null;
}): CrownServersBinding | undefined {
  const { environmentId, threadId, cwd, openInBrowserPanel } = input;
  const listsServers = useEnvironmentServerConfigSelector(environmentId, selectListsThreadServers);
  const stopsServers = useEnvironmentServerConfigSelector(environmentId, selectStopsThreadServers);
  const nodeLabel = useEnvironmentServerConfigSelector(environmentId, selectNodeLabel);
  const listCapability = useHostedRpcCapability(
    WS_METHODS.threadsSubscribeLocalServers,
    environmentId,
  );
  const stopCapability = useHostedRpcCapability(WS_METHODS.threadsStopLocalServer, environmentId);
  const visible = useDocumentVisible();
  const [list, setList] = useState<ThreadLocalServerList | null>(null);
  const [stopping, setStopping] = useState<ReadonlySet<number>>(NOT_STOPPING);

  const following =
    input.enabled &&
    visible &&
    listsServers &&
    listCapability.allowed &&
    environmentId !== null &&
    threadId !== null;
  useEffect(() => {
    if (!following || environmentId === null || threadId === null) return;
    const subscribe = readEnvironmentApi(environmentId)?.threads?.subscribeLocalServers;
    if (subscribe === undefined) return;
    return watchThreadLocalServers(subscribe, threadId, setList);
  }, [environmentId, following, threadId]);

  const servers =
    listsServers && listCapability.allowed && list !== null && list.threadId === threadId
      ? list.servers
      : NO_SERVERS;
  // The node's side: there `localhost` is the node, wherever this client runs.
  const browser = useBrowserMode(environmentId, "node");
  const forwarding = usePreviewForwarding(environmentId);
  const ownBackend = isDesktopOwnBackend(environmentId);
  const thisComputer = environmentId !== null && (ownBackend || nodeIsThisComputer(environmentId));
  const pageTarget = {
    mode: browser.nodeClient === null && browser.mode === "node" ? "iframe" : browser.mode,
    panel: openInBrowserPanel !== null,
    ownBackend,
    nodeIsThisComputer: thisComputer,
  } as const;
  const target = resolveNodePortPageTarget({ ...pageTarget, forwarding });
  // Where Open goes when the forward finds the node on this computer after all.
  const withoutForward = resolveNodePortPageTarget({ ...pageTarget, forwarding: null });
  const nodeClient = browser.nodeClient;

  const open = useCallback(
    (server: ThreadLocalServer) => {
      // Built here from the port, never taken from the node: Open only ever goes to localhost.
      const url = `http://localhost:${server.port}/`;
      const openWithout = (to: NodePortPageTarget) => {
        if (to === "external" || to === "forward" || openInBrowserPanel === null) {
          openExternalLink(url, "Could not open the server");
          return;
        }
        const page =
          to === "node" && nodeClient !== null
            ? ({ kind: "node", client: nodeClient } as const)
            : to === "native"
              ? ({ kind: "native" } as const)
              : ({ kind: "frame" } as const);
        void openProjectBrowserPage(page, { environmentId, cwd, url })
          .then(openInBrowserPanel)
          .catch((error: unknown) =>
            toastManager.add({
              type: "error",
              title: "Could not open the server",
              description: errorMessage(error, "The Browser panel refused it."),
            }),
          );
      };
      if (target !== "forward" || environmentId === null || threadId === null) {
        openWithout(target);
        return;
      }
      void loadThreadServerForwards()
        .then(async (forwards) => {
          try {
            await forwards.openThreadServerForwarded({
              environmentId,
              threadId,
              server,
              cwd,
              inPanel: openInBrowserPanel !== null,
            });
          } catch (error) {
            // The environment runs on this computer after all: its localhost is the node's.
            if (error instanceof forwards.ThreadServerOnThisComputerError) return "this-computer";
            throw error;
          }
          return "forwarded";
        })
        .then((outcome) => {
          if (outcome === "this-computer") openWithout(withoutForward);
          else openInBrowserPanel?.();
        })
        .catch((error: unknown) => {
          toastManager.add({
            type: "error",
            title: `Could not forward port ${server.port}`,
            description: errorMessage(error, "The port could not be forwarded to this computer."),
          });
        });
    },
    [cwd, environmentId, nodeClient, openInBrowserPanel, target, threadId, withoutForward],
  );

  const canStop = stopsServers && stopCapability.allowed;
  const stop = useCallback(
    (server: ThreadLocalServer) => {
      if (environmentId === null || threadId === null) return;
      // Re-read at click time, so a stale render cannot get past a role change.
      const capability = readHostedRpcCapability(WS_METHODS.threadsStopLocalServer, environmentId);
      const stopServer = readEnvironmentApi(environmentId)?.threads?.stopLocalServer;
      const threadRef = { environmentId, threadId };
      if (!capability.allowed || stopServer === undefined) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Could not stop the server",
            description: capability.reason ?? "This node cannot stop servers.",
            data: { threadRef },
          }),
        );
        return;
      }
      setStopping((current) => new Set(current).add(server.pid));
      void stopServer({
        threadId,
        pid: server.pid,
        startTimeMs: server.startTimeMs,
        port: server.port,
      })
        .then((result) => {
          if (result.stopped) return;
          toastManager.add(
            stackedThreadToast({
              type: "warning",
              title: `${serverDisplayName(server)} is still running`,
              description: "It did not stop in time. You can try again.",
              data: { threadRef },
            }),
          );
        })
        .catch((error: unknown) =>
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: `Could not stop ${serverDisplayName(server)}`,
              description: describeThreadLocalServerStopFailure(error),
              data: { threadRef },
            }),
          ),
        )
        .finally(() =>
          setStopping((current) => {
            const next = new Set(current);
            next.delete(server.pid);
            return next;
          }),
        );
    },
    [environmentId, threadId],
  );

  return useMemo<CrownServersBinding | undefined>(
    () =>
      servers.length === 0
        ? undefined
        : {
            servers,
            open,
            opensIn:
              target === "external" || (target === "forward" && openInBrowserPanel === null)
                ? "external"
                : "browser-panel",
            // The node's tabs and a forward reach its localhost; anything else does only on
            // that computer.
            remoteNodeLabel:
              thisComputer || target === "node" || target === "forward"
                ? null
                : (nodeLabel ?? "the node's computer"),
            stop: canStop ? stop : null,
            stopping,
          },
    [canStop, nodeLabel, open, openInBrowserPanel, servers, stop, stopping, target, thisComputer],
  );
}
