// FILE: filesArrivingBanner.tsx
// Purpose: The banner a thread moved here from another computer shows while
//          its files are still on the way ("Continue on another computer",
//          two steps): where they come from, how far the upload is when this
//          client is the one sending them, and Discard. Sending is blocked
//          meanwhile (the node refuses a turn too); the banner says why.
// Layer: Web UI, a composer banner item, plus the small store the move dialog
//        writes its progress to after it switched to the thread.

import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
// Types only: the move's module loads with its dialog, never with a thread's view.
import type { ContinueElsewhereProgress } from "@ryco/client-runtime/state/threads/continueElsewhere";
import type { EnvironmentId, OrchestrationThreadActivity, ThreadId } from "@ryco/contracts";
import { threadFilesArriving } from "@ryco/shared/threadFork";
import { LoaderCircleIcon } from "lucide-react";
import { useMemo } from "react";
import { create } from "zustand";

import { useThreadActions } from "../../hooks/useThreadActions";
import { Button } from "../ui/button";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

export const FILES_ARRIVING_COPY = {
  title: (machine: string) => `Files still arriving from ${machine}`,
  description: "The conversation is here; sending waits until its worktree is ready.",
  blocked: (machine: string) =>
    `This thread's files are still arriving from ${machine}. You can send once they are here.`,
  discard: "Discard",
} as const;

interface ArrivalsState {
  /** By scoped thread key: the move this client runs into that thread. */
  readonly byThreadKey: Readonly<Record<string, ContinueElsewhereProgress>>;
}

const useArrivals = create<ArrivalsState>()(() => ({ byThreadKey: {} }));

/** Records (or, with null, forgets) the progress of the files this client sends to a thread. */
export function setContinueElsewhereArrival(
  ref: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
  progress: ContinueElsewhereProgress | null,
): void {
  const key = scopedThreadKey(scopeThreadRef(ref.environmentId, ref.threadId));
  useArrivals.setState((state) => {
    if (progress === null) {
      if (!(key in state.byThreadKey)) return state;
      const { [key]: _gone, ...rest } = state.byThreadKey;
      return { byThreadKey: rest };
    }
    return { byThreadKey: { ...state.byThreadKey, [key]: progress } };
  });
}

/** The machine a thread's files still come from, or null once they arrived. */
export function useThreadFilesArriving(
  thread: { readonly activities: ReadonlyArray<OrchestrationThreadActivity> } | null,
): { readonly machineLabel: string } | null {
  return useMemo(() => (thread ? threadFilesArriving(thread.activities) : null), [thread]);
}

function progressLine(progress: ContinueElsewhereProgress | undefined): string | null {
  if (progress === undefined) return null;
  if (progress.phase === "uploading" && progress.totalBytes > 0) {
    const percent = Math.min(100, Math.floor((progress.uploadedBytes / progress.totalBytes) * 100));
    return `Sending the work… ${percent}%`;
  }
  if (progress.phase === "packing") return "Packing the work…";
  if (progress.phase === "arriving") return "Laying the files into the new worktree…";
  return null;
}

export function useFilesArrivingBannerItem(
  thread: {
    readonly id: ThreadId;
    readonly environmentId: EnvironmentId;
    readonly activities: ReadonlyArray<OrchestrationThreadActivity>;
  } | null,
): ComposerBannerStackItem | null {
  const arriving = useThreadFilesArriving(thread);
  const key = thread ? scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) : null;
  const progress = useArrivals((state) => (key === null ? undefined : state.byThreadKey[key]));
  const { deleteThread } = useThreadActions();
  return useMemo(() => {
    if (arriving === null || thread === null) return null;
    const line = progressLine(progress);
    return {
      id: "files-arriving",
      variant: "info",
      icon: <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" />,
      title: FILES_ARRIVING_COPY.title(arriving.machineLabel),
      description: (
        <>
          {FILES_ARRIVING_COPY.description}
          {line === null ? null : <span className="block tabular-nums">{line}</span>}
        </>
      ),
      // A move this client is not running (closed mid-way, another device) can be let go here;
      // the original on the other machine stays usable until a move finishes.
      ...(progress === undefined
        ? {
            actions: (
              <Button
                size="xs"
                variant="outline"
                data-testid="files-arriving-discard"
                onClick={() =>
                  void deleteThread(scopeThreadRef(thread.environmentId, thread.id), {
                    optimistic: true,
                  })
                }
              >
                {FILES_ARRIVING_COPY.discard}
              </Button>
            ),
          }
        : {}),
    };
  }, [arriving, deleteThread, progress, thread]);
}
