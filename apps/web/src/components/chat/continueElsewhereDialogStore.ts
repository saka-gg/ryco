// FILE: continueElsewhereDialogStore.ts
// Purpose: Opens the app's one "Continue on another computer" dialog from a
//          thread's menu, and decides whether a thread's machine offers moves.
// Layer: Web UI state. The dialog (`ContinueElsewhereDialog.tsx`) loads lazily
//        on first open; entry points import only this module.

import type { ScopedThreadRef, ServerConfig } from "@ryco/contracts";
import { create } from "zustand";

export interface ContinueElsewhereDialogState {
  readonly open: boolean;
  /** Bumps on every open so the dialog's form starts fresh. */
  readonly token: number;
  /** Kept after closing so the content stays while the dialog folds. */
  readonly threadRef: ScopedThreadRef | null;
}

export const useContinueElsewhereDialogStore = create<ContinueElsewhereDialogState>()(() => ({
  open: false,
  token: 0,
  threadRef: null,
}));

export function openContinueElsewhereDialog(threadRef: ScopedThreadRef): void {
  useContinueElsewhereDialogStore.setState((state) => ({
    open: true,
    token: state.token + 1,
    threadRef,
  }));
}

export function closeContinueElsewhereDialog(): void {
  if (!useContinueElsewhereDialogStore.getState().open) return;
  useContinueElsewhereDialogStore.setState({ open: false });
}

/**
 * The thread's own machine can send a move: it exports checkouts (`projectCopy`) and records the
 * continuation (`threadForkCarriedWorkspace` comes with `thread.continuation.record`).
 */
export function continueElsewhereSourceSupported(
  config: Pick<ServerConfig, "environment"> | null | undefined,
): boolean {
  const capabilities = config?.environment.capabilities;
  return capabilities?.projectCopy === true && capabilities?.threadForkCarriedWorkspace === true;
}
