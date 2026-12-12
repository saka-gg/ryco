import {
  EnvironmentId,
  ThreadId,
  type ScopedThreadRef,
  type DesktopWorkspaceStatePush,
  type DesktopWorkspaceStateProjection,
} from "@ryco/contracts";
import type { ThreadRelayOwner } from "./desktopWorkspaceRelay.ts";

/** Project only the launch-time machine. A later sign-in on the same client
 * cannot rebind the document to a different account or replacement node. */
export function projectThreadWindowState(
  state: DesktopWorkspaceStatePush,
  owner: ThreadRelayOwner,
): DesktopWorkspaceStateProjection {
  const authorized =
    state.status === "ready" && owner.access !== null && state.accountId === owner.access.accountId;
  const machines = authorized
    ? state.machines.filter(
        (machine) =>
          machine.nodeId === owner.access?.nodeId && machine.environmentId === owner.environmentId,
      )
    : [];
  return {
    status: authorized ? "ready" : "signed-out",
    accountId: authorized ? state.accountId : null,
    localEnvironmentId: null,
    machines,
    snapshots: [],
    queuedEnvironmentIds: [],
    activeConnectionCount: machines.filter((machine) => machine.connectionState === "connected")
      .length,
  };
}

/** IPC accepts exactly the two identifiers. Never accept a URL, title, command or search values. */
export function parseThreadWindowTarget(input: unknown): ScopedThreadRef | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const { environmentId, threadId } = input as Record<string, unknown>;
  if (Object.keys(input).length !== 2 || !validId(environmentId) || !validId(threadId)) return null;
  return { environmentId: EnvironmentId.make(environmentId), threadId: ThreadId.make(threadId) };
}

function validId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 2048 &&
    value.trim() === value &&
    value !== "." &&
    value !== ".." &&
    !/[\p{Cc}\p{Cs}]/u.test(value)
  );
}

/** Electron uses hash history. Only the application chooses the origin, path and query. */
export function threadWindowUrl(base: string, target: ScopedThreadRef | undefined): string {
  if (!target) return base;
  const url = new URL(base);
  url.hash = `/${encodeURIComponent(target.environmentId)}/${encodeURIComponent(target.threadId)}`;
  return url.href;
}

interface ThreadWindow {
  isDestroyed(): boolean;
  readonly webContents: { getURL(): string };
  once(event: "closed", callback: () => void): unknown;
}

/** A second click while opening, or with the workspace panel open, focuses the same chat.
 * A window navigated elsewhere is left alone. Its location never supplies a launch URL. */
function matches(url: string, launch: ScopedThreadRef, requested: ScopedThreadRef): boolean {
  if (launch.environmentId !== requested.environmentId) return false;
  try {
    const hash = url ? new URL(url).hash : "";
    if (hash === "") {
      return launch.threadId === requested.threadId;
    }
    const parts = hash.slice(1).split(/[?#]/u, 1)[0]?.split("/");
    return (
      parts?.length === 3 &&
      parts[0] === "" &&
      decodeURIComponent(parts[1]!) === requested.environmentId &&
      decodeURIComponent(parts[2]!) === requested.threadId
    );
  } catch {
    return false;
  }
}

export function createThreadWindows<W extends ThreadWindow>(deps: {
  readonly create: (ref: ScopedThreadRef) => W;
  readonly reveal: (window: W) => void;
  readonly canReuse?: (window: W) => boolean;
  readonly lastClosed: () => void;
}) {
  const windows = new Map<W, ScopedThreadRef>();
  return {
    list: () => [...windows.keys()].filter((window) => !window.isDestroyed()),
    open(input: unknown) {
      const target = parseThreadWindowTarget(input);
      if (!target) return false;
      for (const [window, launch] of windows) {
        if (
          !window.isDestroyed() &&
          matches(window.webContents.getURL(), launch, target) &&
          deps.canReuse?.(window) !== false
        ) {
          deps.reveal(window);
          return true;
        }
      }
      const window = deps.create(target);
      windows.set(window, target);
      window.once("closed", () => {
        windows.delete(window);
        if (windows.size === 0) deps.lastClosed();
      });
      return true;
    },
  };
}
