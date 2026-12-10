import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@ryco/contracts";
import { GUEST_SHARE_WS_METHODS, type GuestShareThreadState } from "@ryco/contracts/guest-share";
import { scopedThreadKey } from "@ryco/client-runtime/scoped";
import { useEffect, useState } from "react";
import { create } from "zustand";

import { readEnvironmentConnection } from "~/environments/runtime";
import { useHostedRpcCapability } from "~/hostedHub/capabilities";

/** Which thread's guest-sharing dialog is open; one at a time. */
interface GuestShareDialogStore {
  readonly openThreadKey: string | null;
  readonly open: (thread: ScopedThreadRef) => void;
  readonly close: () => void;
}

export const useGuestShareDialogStore = create<GuestShareDialogStore>((set) => ({
  openThreadKey: null,
  open: (thread) => set({ openThreadKey: scopedThreadKey(thread) }),
  close: () => set({ openThreadKey: null }),
}));

export type GuestShareStateResult =
  | { readonly status: "loading" | "unavailable"; readonly state: null }
  | { readonly status: "ready"; readonly state: GuestShareThreadState };

const LOADING: GuestShareStateResult = { status: "loading", state: null };
const UNAVAILABLE: GuestShareStateResult = { status: "unavailable", state: null };

/**
 * The owner's live view of one thread's guest links, guests and waiting
 * messages. Only an owner may read it, so a viewer, an operator, or a node
 * without guest sharing ends as `unavailable` (the node refuses the stream).
 */
export function useGuestShareState(input: {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
  readonly enabled: boolean;
}): GuestShareStateResult {
  const { environmentId, threadId, enabled } = input;
  const capability = useHostedRpcCapability(GUEST_SHARE_WS_METHODS.subscribe, environmentId);
  const allowed = enabled && capability.allowed && environmentId !== null && threadId !== null;
  const [result, setResult] = useState<{
    readonly key: string;
    readonly value: GuestShareStateResult;
  } | null>(null);
  const key = allowed ? `${environmentId}:${threadId}` : null;

  useEffect(() => {
    if (key === null || environmentId === null || threadId === null) return;
    const client = readEnvironmentConnection(environmentId)?.client;
    if (!client) {
      setResult({ key, value: UNAVAILABLE });
      return;
    }
    return client.guestShare.subscribe(
      { threadId },
      (state) => setResult({ key, value: { status: "ready", state } }),
      { onError: () => setResult({ key, value: UNAVAILABLE }) },
    );
  }, [environmentId, key, threadId]);

  if (key === null) return UNAVAILABLE;
  return result?.key === key ? result.value : LOADING;
}
