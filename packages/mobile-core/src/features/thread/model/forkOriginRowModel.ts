import {
  FORK_ORIGIN_COPY,
  forkOriginAccessibleLabel,
  forkOriginCheckoutLine,
  forkOriginHeadline,
  forkOriginProviderLine,
  type ForkOriginTimelineEntry,
} from "@ryco/client-runtime/state/session";
import type { ThreadAvailability } from "@ryco/client-runtime/state/threads";
import type { EnvironmentId, MessageId, ThreadId } from "@ryco/contracts";

/**
 * A Task of the machine a moved thread came from (`ThreadForkOrigin.tasks`). The Task stays
 * there: it opens on that machine while the phone is connected to it, else the line says so.
 */
export interface ForkOriginTaskLine {
  readonly taskId: string;
  /** `Task “…” lives on Laptop.` */
  readonly text: string;
  /** The Task to open (the `TaskDetail` route); null while the phone can't reach its machine. */
  readonly open: { readonly environmentId: EnvironmentId; readonly taskId: string } | null;
  /** Why it can't open now; null when it can. */
  readonly offline: string | null;
}

/** The fork-origin divider as the native timeline shows it; every line is shared copy. */
export interface ForkOriginRowModel {
  readonly headline: string;
  /** The source to open from the headline; null unless it is on this node (never when moved). */
  readonly sourceThreadId: ThreadId | null;
  /** The reply the fork ends at: the source opens scrolled to it. Null without a link. */
  readonly sourceMessageId: MessageId | null;
  /** Shown under the headline instead of a link once the source is known to be gone. */
  readonly sourceUnavailable: string | null;
  readonly providerLine: string;
  readonly checkoutLine: string;
  readonly notices: ReadonlyArray<string>;
  /** A moved thread's Tasks on its source machine, one line each; empty for anything else. */
  readonly tasks: ReadonlyArray<ForkOriginTaskLine>;
  readonly accessibilityLabel: string;
}

/**
 * The headline keeps the title recorded at fork time in every state, so a deleted source still
 * reads as where the fork came from. Only a source known to be missing says it is gone; while
 * availability is unknown the divider is plain text with no claim either way.
 */
export function buildForkOriginRowModel(input: {
  readonly marker: ForkOriginTimelineEntry;
  /** Whether the source is on the node (`selectThreadAvailabilityByRef`). */
  readonly source: ThreadAvailability;
  /** The phone is connected to the machine a moved thread came from (its Tasks open there). */
  readonly originConnected?: boolean;
  /**
   * What stands in for the source's title while sharing mode hides it
   * (`isKeptNameHiddenWhileSharing`); the source is no link then. Null to name it.
   */
  readonly privateSource?: string | null;
}): ForkOriginRowModel {
  const { marker, source, privateSource = null } = input;
  const { origin } = marker;
  const originConnected = input.originConnected === true;
  const tasks: ReadonlyArray<ForkOriginTaskLine> =
    origin === undefined
      ? []
      : (origin.tasks ?? []).map((task) => ({
          taskId: task.taskId,
          text: FORK_ORIGIN_COPY.task(task.title, origin.machineLabel),
          open: originConnected
            ? { environmentId: origin.sourceEnvironmentId, taskId: task.taskId }
            : null,
          offline: originConnected ? null : FORK_ORIGIN_COPY.taskOffline(origin.machineLabel),
        }));
  const accessibilityLabel = forkOriginAccessibleLabel(marker, privateSource);
  // A thread moved from another machine: its original is on that machine (archived there), so
  // this row neither links to it nor calls it gone.
  const moved = marker.origin !== undefined;
  const available = !moved && privateSource === null && source === "available";
  const missing = !moved && source === "missing";
  return {
    headline: forkOriginHeadline(marker, privateSource),
    sourceThreadId: available ? marker.sourceThreadId : null,
    sourceMessageId: available ? marker.sourceMessageId : null,
    sourceUnavailable: missing ? FORK_ORIGIN_COPY.sourceUnavailable : null,
    providerLine: forkOriginProviderLine(marker),
    checkoutLine: forkOriginCheckoutLine(marker),
    notices: marker.notices,
    tasks,
    accessibilityLabel: missing
      ? `${accessibilityLabel}. ${FORK_ORIGIN_COPY.sourceUnavailable.replace(/\.+$/, "")}`
      : accessibilityLabel,
  };
}
