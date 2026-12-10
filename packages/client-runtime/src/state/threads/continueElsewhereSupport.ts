/**
 * Whether a machine can send or take "Continue on another computer"
 * (docs/thread-forks.md#continue-on-another-computer), from its advertised capabilities. Kept
 * apart from `continueElsewhereView.ts` and free of imports, so a thread menu on a client's first
 * screen can ask without loading the move's view rules.
 *
 * @module continueElsewhereSupport
 */

/** The part of a machine's server config the move reads: its capabilities. */
export interface ContinueElsewhereServerFacts {
  readonly environment: {
    readonly capabilities: {
      readonly projectCopy?: boolean | undefined;
      readonly threadForkCarried?: boolean | undefined;
      readonly threadForkCarriedWorkspace?: boolean | undefined;
      readonly threadForkCarriedArriving?: boolean | undefined;
      readonly threadForkCarriedTasks?: boolean | undefined;
    };
  };
}

/**
 * The thread's own machine can send a move: it exports checkouts (`projectCopy`) and records the
 * continuation (`threadForkCarriedWorkspace` comes with `thread.continuation.record`).
 */
export function continueElsewhereSourceSupported(
  config: ContinueElsewhereServerFacts | null | undefined,
): boolean {
  const capabilities = config?.environment.capabilities;
  return capabilities?.projectCopy === true && capabilities?.threadForkCarriedWorkspace === true;
}
