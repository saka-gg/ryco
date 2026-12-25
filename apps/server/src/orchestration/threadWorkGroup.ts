/**
 * threadWorkGroup - how a thread's work group record changes (`@ryco/contracts/thread-work-group`).
 *
 * Pure module: no services, no I/O.
 *
 * @module threadWorkGroup
 */
import {
  type ThreadWorkGroup,
  type ThreadWorkGroupRecordCommand,
  WORK_GROUP_PEERS_MAX,
  type WorkGroupPeer,
} from "@ryco/contracts";

const samePeer = (left: WorkGroupPeer, right: WorkGroupPeer) =>
  left.threadId === right.threadId && left.environmentId === right.environmentId;

/**
 * The record with what the command adds, or null when it adds nothing. The first `startedBy` and
 * the first generated title stand. A peer already known keeps its place: the list only changes
 * when a new thread writes, so a busy exchange records one event, not one per message.
 */
export function recordWorkGroup(
  current: ThreadWorkGroup | undefined,
  change: Pick<ThreadWorkGroupRecordCommand, "startedBy" | "peer" | "title">,
): ThreadWorkGroup | null {
  const { startedBy, peer, title } = change;
  const peers = current?.peers ?? [];
  const next: ThreadWorkGroup = {
    ...current,
    ...(startedBy !== undefined && current?.startedBy === undefined ? { startedBy } : {}),
    ...(peer !== undefined && !peers.some((known) => samePeer(known, peer))
      ? { peers: [peer, ...peers].slice(0, WORK_GROUP_PEERS_MAX) }
      : {}),
    ...(title !== undefined && current?.title === undefined ? { title } : {}),
  };
  return next.startedBy === current?.startedBy &&
    next.peers === current?.peers &&
    next.title === current?.title
    ? null
    : next;
}

/** The record with the user's own title, or without it for null; null when nothing changes. */
export function renameWorkGroup(
  current: ThreadWorkGroup | undefined,
  title: string | null,
): ThreadWorkGroup | null {
  if ((current?.customTitle ?? null) === title) return null;
  const { customTitle: _previous, ...rest } = current ?? {};
  return title === null ? rest : { ...rest, customTitle: title };
}
