import type { CheckpointRevertMode } from "@ryco/client-runtime/state/session";
import { useCallback, useEffect, useRef, useState } from "react";

export type CheckpointRevertChoiceRequest =
  | {
      /** "Edit from here" under a sent message. */
      readonly kind: "edit-from-here";
      /** The machine can rewind the conversation and keep the files (`conversationRevert`). */
      readonly keepFilesAvailable: boolean;
      /**
       * The checkpoint an earlier revert left changes in place at, which restoring
       * the files would discard too (`revertKeptChangesDiscardedBy`); null when none.
       */
      readonly keptChangesTurnCount: number | null;
    }
  | {
      /** "Undo" on a turn's changed files, on a machine that takes `thread.files.revert`. */
      readonly kind: "undo-files";
      /** The agent can forget turns too, so "Revert thread too" is offered. */
      readonly revertThreadAvailable: boolean;
      readonly keptChangesTurnCount: number | null;
    };

/**
 * One revert choice at a time: `requestChoice` opens the dialog and resolves
 * with the user's answer (null when cancelled, closed, or replaced).
 */
export function useCheckpointRevertChoice() {
  const [request, setRequest] = useState<CheckpointRevertChoiceRequest | null>(null);
  const resolveRef = useRef<((mode: CheckpointRevertMode | null) => void) | null>(null);

  const settle = useCallback((mode: CheckpointRevertMode | null) => {
    const resolve = resolveRef.current;
    resolveRef.current = null;
    setRequest(null);
    resolve?.(mode);
  }, []);

  const requestChoice = useCallback((next: CheckpointRevertChoiceRequest) => {
    resolveRef.current?.(null);
    return new Promise<CheckpointRevertMode | null>((resolve) => {
      resolveRef.current = resolve;
      setRequest(next);
    });
  }, []);

  // An unmounted view never leaves a revert waiting on an answer.
  useEffect(() => () => resolveRef.current?.(null), []);

  return { request, requestChoice, settle };
}
