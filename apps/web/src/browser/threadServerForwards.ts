/**
 * Opens a thread's dev server on a remote node from the desktop app through a port forward
 * (`desktopBridge.previewForward`), so the page loads on this computer as if it ran here.
 *
 * - The forward is created on the first Open and reused: the window holds it for the server
 *   (pid, start time and port), and Open again, here or in a tab, rides the same forward.
 * - The hold ends when the server leaves the thread's list (it stopped, or a new process took
 *   the port) and when the environment's forwards stop (it disconnected). A Browser panel tab
 *   that shows the page holds the forward too, until it closes, so its `localhost` never falls
 *   back to this computer's port; new connections then get the node's "nothing listens" page.
 * - While it holds forwards for a thread, this module follows the thread's server list on its
 *   own, so the hold ends even when nothing else shows the list.
 *
 * Loaded on first use, off the boot path.
 */
import { watchThreadLocalServers } from "@ryco/client-runtime/rpc/threadLocalServers";
import type { EnvironmentId, ThreadId, ThreadLocalServer } from "@ryco/contracts";
import {
  forwardedPreviewUrl,
  PREVIEW_FORWARD_SAME_MACHINE_MESSAGE,
} from "@ryco/shared/previewTunnel";

import { readEnvironmentApi } from "../environmentApi";
import { desktopInvokeErrorMessage } from "../lib/desktopInvokeError";
import { openExternalLink } from "../lib/openExternalLink";
import { projectBrowserKey, useBrowserUi } from "./browserState";

/** The forward found the environment on this computer: its localhost needs no forward. */
export class ThreadServerOnThisComputerError extends Error {
  constructor() {
    super(PREVIEW_FORWARD_SAME_MACHINE_MESSAGE);
    this.name = "ThreadServerOnThisComputerError";
  }
}

const forwardError = (error: unknown, port: number): Error => {
  const message = desktopInvokeErrorMessage(error, `Could not forward port ${port}.`);
  return message.includes(PREVIEW_FORWARD_SAME_MACHINE_MESSAGE)
    ? new ThreadServerOnThisComputerError()
    : new Error(message);
};

type PreviewForwardBridge = NonNullable<NonNullable<Window["desktopBridge"]>["previewForward"]>;

interface ThreadHolds {
  /** Holder → the server it holds a forward for. */
  readonly holders: Map<string, ThreadLocalServer>;
  stop: () => void;
}

const threads = new Map<string, ThreadHolds>();
let unsubscribeForwards: (() => void) | null = null;

const threadKeyOf = (environmentId: EnvironmentId, threadId: ThreadId) =>
  `${environmentId}\u0000${threadId}`;

/** One hold per server process: a restarted server on the same port is another one. */
export function threadServerHolder(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  server: Pick<ThreadLocalServer, "pid" | "startTimeMs" | "port">,
): string {
  return `thread-server:${environmentId}:${threadId}:${server.port}:${server.pid}:${server.startTimeMs}`;
}

/** The holders whose server is no longer in `servers`. */
export function departedHolders(
  holders: ReadonlyMap<string, ThreadLocalServer>,
  servers: ReadonlyArray<ThreadLocalServer>,
): string[] {
  const listed = new Set(
    servers.map((server) => `${server.port}:${server.pid}:${server.startTimeMs}`),
  );
  const departed: string[] = [];
  for (const [holder, server] of holders) {
    if (!listed.has(`${server.port}:${server.pid}:${server.startTimeMs}`)) departed.push(holder);
  }
  return departed;
}

function bridge(): PreviewForwardBridge {
  const previewForward = window.desktopBridge?.previewForward;
  if (!previewForward) throw new Error("This window cannot forward ports.");
  return previewForward;
}

function releaseHolder(threadKey: string, holder: string): void {
  const thread = threads.get(threadKey);
  if (!thread?.holders.delete(holder)) return;
  void window.desktopBridge?.previewForward?.release(holder).catch(() => undefined);
  if (thread.holders.size > 0) return;
  threads.delete(threadKey);
  thread.stop();
}

/**
 * Forgets holds whose forward stopped in main (the environment disconnected, or its port was
 * refused). Main already let go of them.
 */
function followForwards(previewForward: PreviewForwardBridge): void {
  if (unsubscribeForwards !== null) return;
  unsubscribeForwards = previewForward.onChange((forwards) => {
    const live = new Set(
      forwards.map((forward) => `${forward.environmentId}:${forward.remotePort}`),
    );
    for (const [threadKey, thread] of [...threads]) {
      const environmentId = threadKey.slice(0, threadKey.indexOf("\u0000"));
      for (const [holder, server] of [...thread.holders]) {
        if (!live.has(`${environmentId}:${server.port}`)) releaseHolder(threadKey, holder);
      }
    }
  });
}

function track(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  holder: string,
  server: ThreadLocalServer,
): void {
  const threadKey = threadKeyOf(environmentId, threadId);
  let thread = threads.get(threadKey);
  if (thread === undefined) {
    const created: ThreadHolds = { holders: new Map(), stop: () => undefined };
    threads.set(threadKey, created);
    thread = created;
    const subscribe = readEnvironmentApi(environmentId)?.threads?.subscribeLocalServers;
    if (subscribe !== undefined) {
      created.stop = watchThreadLocalServers(subscribe, threadId, (list) => {
        if (list.threadId !== threadId) return;
        for (const departed of departedHolders(created.holders, list.servers)) {
          releaseHolder(threadKey, departed);
        }
      });
    }
  }
  thread.holders.set(holder, server);
}

/**
 * Opens `server`'s page through a forward of its port: in a new tab of the project's Browser
 * panel (`project`, the panel's key) when given, else in the system browser. Throws a readable
 * error when the forward cannot be made (nothing listens, forwarding is off on the node, the
 * session may not, the environment cannot be reached); nothing opens then. An environment that
 * turns out to run on this computer throws `ThreadServerOnThisComputerError`.
 */
export async function openThreadServerForwarded(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly server: ThreadLocalServer;
  readonly cwd: string | null;
  readonly inPanel: boolean;
}): Promise<void> {
  const { environmentId, threadId, server } = input;
  const previewForward = bridge();
  followForwards(previewForward);
  // Built from the port, never taken from the node: Open only ever goes to localhost.
  const url = `http://localhost:${server.port}/`;
  const holder = threadServerHolder(environmentId, threadId, server);
  const forward = await previewForward
    .hold({ environmentId, port: server.port, holder })
    .catch((error: unknown) => {
      throw forwardError(error, server.port);
    });
  track(environmentId, threadId, holder, server);
  if (!input.inPanel) {
    openExternalLink(forwardedPreviewUrl(url, forward.localPort), "Could not open the server");
    return;
  }
  const project = projectBrowserKey(environmentId, input.cwd);
  const opened = await previewForward.open({ environmentId, url, project }).catch((error) => {
    throw forwardError(error, server.port);
  });
  const ui = useBrowserUi.getState();
  ui.setSide(project, "computer");
  ui.select(project, opened.tab);
}

/** Drops every hold, for tests and for a window that starts over. */
export function resetThreadServerForwards(): void {
  for (const [threadKey, thread] of [...threads]) {
    threads.delete(threadKey);
    thread.stop();
  }
  unsubscribeForwards?.();
  unsubscribeForwards = null;
}
