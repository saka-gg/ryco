import type { ProjectCopyResumeRequest } from "@ryco/client-runtime/projectCopy/manager";
import type { ProjectCopyView } from "@ryco/client-runtime/projectCopy/progressView";
import { useSyncExternalStore } from "react";

/**
 * The project copy notice and where its taps go, apart from the copy manager
 * (`mobileCopyManager`): the root host renders the notice at every launch, and
 * the manager reads its stored copies synchronously from SQLite and loads the
 * shared manager and its schemas when it is first used, which must not be the
 * first render. The manager sets the notice; the host loads it once the launch
 * is idle.
 */

/** The copy that tells the user how it goes outside the copy screen, with what tapping it does. */
export interface ProjectCopyNotice {
  readonly copyId: string;
  readonly view: ProjectCopyView | { readonly title: string; readonly description: string };
  readonly kind: "progress" | "result" | "interrupted";
  readonly primary: { readonly label: string; readonly run: () => void } | null;
  readonly secondary: { readonly label: string; readonly run: () => void } | null;
}

let notice: ProjectCopyNotice | null = null;
const noticeListeners = new Set<() => void>();

export function setProjectCopyNotice(next: ProjectCopyNotice | null): void {
  notice = next;
  for (const listener of Array.from(noticeListeners)) listener();
}

function subscribeNotice(listener: () => void): () => void {
  noticeListeners.add(listener);
  return () => {
    noticeListeners.delete(listener);
  };
}

/** The current copy notice, subscribed. */
export function useProjectCopyNotice(): ProjectCopyNotice | null {
  return useSyncExternalStore(
    subscribeNotice,
    () => notice,
    () => notice,
  );
}

export function readProjectCopyNotice(): ProjectCopyNotice | null {
  return notice;
}

export function dismissProjectCopyNotice(): void {
  setProjectCopyNotice(null);
}

/** Opens the copy screen on a copy (the notice's tap target); the root host registers it. */
let openCopyScreen: ((copyId: string) => void) | null = null;
let openStoppedCopy: ((request: ProjectCopyResumeRequest) => void) | null = null;

export function openProjectCopyScreen(copyId: string): void {
  openCopyScreen?.(copyId);
}

export function openStoppedProjectCopy(request: ProjectCopyResumeRequest): void {
  openStoppedCopy?.(request);
}

export function registerProjectCopyNavigation(input: {
  readonly openCopy: (copyId: string) => void;
  /** Opens the copy screen on a stopped copy, on its own checkout and destination. */
  readonly openStopped: (request: ProjectCopyResumeRequest) => void;
}): () => void {
  openCopyScreen = input.openCopy;
  openStoppedCopy = input.openStopped;
  return () => {
    if (openCopyScreen === input.openCopy) openCopyScreen = null;
    if (openStoppedCopy === input.openStopped) openStoppedCopy = null;
  };
}
