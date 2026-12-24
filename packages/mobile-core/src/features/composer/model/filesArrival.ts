import { threadFilesArriving } from "@ryco/shared/threadFork";

/** The machine a chat's files are still arriving from. */
export type ThreadFilesArrival = { readonly machineLabel: string };

/** A notice also blocks Send. The shared thread activities take over at live detail. */
export function threadFilesArrivalNotice(
  activities: Parameters<typeof threadFilesArriving>[0] | undefined,
  liveDetailLoaded: boolean,
  local: ThreadFilesArrival | undefined,
): string | null {
  const arriving =
    (activities && threadFilesArriving(activities)) ?? (liveDetailLoaded ? null : local);
  if (!arriving) return null;
  const next = local
    ? "If the transfer fails, you’ll return to the original thread with your draft."
    : "You can keep typing while you wait.";
  return `Files still arriving from ${arriving.machineLabel}. Send will be available when they’re here. ${next}`;
}
