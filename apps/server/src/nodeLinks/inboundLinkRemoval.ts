/**
 * Removing an inbound link (`docs/linked-nodes.md`), the one way every path does it: the record
 * goes first, so a session or channel presented in between is already refused; then the link's
 * pairings end (their sockets close with them) and its Hub channels close.
 *
 * Used by the owner's removal (`NodeLinks.removeInbound`) and by superseding: a relinked node's
 * new link, once it is used (its session authenticates, or its Hub channel verifies the link's
 * key), replaces the links the same node held here before it, so relinking never leaves two.
 * Superseding waits for that use, not the redemption: a relink whose answer the acting node
 * never saw (it timed out, and the app then removes the new link) leaves the old link working.
 *
 * @module inboundLinkRemoval
 */
import {
  type NodeLinkId,
  type NodeLinkInbound,
  nodeLinkSessionSubject,
} from "@ryco/contracts/node-links";
import { DateTime, Effect } from "effect";

import type {
  SessionCredentialError,
  SessionCredentialServiceShape,
} from "../auth/Services/SessionCredentialService.ts";
import type { NodeLinkHubShape } from "./NodeLinkHub.ts";
import type { NodeLinkStoreError, NodeLinkStoreShape } from "./NodeLinkStore.ts";

export interface InboundLinkRemovalDeps {
  readonly store: Pick<NodeLinkStoreShape, "listInbound" | "removeInbound">;
  readonly sessions: Pick<SessionCredentialServiceShape, "listActive" | "revoke">;
  /** Absent where the node has no Hub connector wiring (tools, tests). */
  readonly hub: Pick<NodeLinkHubShape, "closeChannels"> | undefined;
}

/** Removes inbound links and ends what they hold here; whether any record was removed. */
export const removeInboundLinks = (
  deps: InboundLinkRemovalDeps,
  linkIds: ReadonlyArray<NodeLinkId>,
): Effect.Effect<boolean, NodeLinkStoreError | SessionCredentialError> =>
  Effect.gen(function* () {
    if (linkIds.length === 0) return false;
    let removed = false;
    for (const linkId of linkIds) {
      if (yield* deps.store.removeInbound(linkId)) removed = true;
    }
    const subjects = new Set(linkIds.map(nodeLinkSessionSubject));
    const active = yield* deps.sessions.listActive();
    for (const session of active.filter((entry) => subjects.has(entry.subject))) {
      yield* deps.sessions.revoke(session.sessionId);
    }
    for (const linkId of linkIds) deps.hub?.closeChannels(linkId);
    return removed;
  });

/** The links `inbound` supersedes: the same node's links created before it. */
const supersededBy = (all: ReadonlyArray<NodeLinkInbound>, inbound: NodeLinkInbound) =>
  all.filter(
    (link) =>
      link.linkId !== inbound.linkId &&
      link.peerEnvironmentId === inbound.peerEnvironmentId &&
      link.createdAt < inbound.createdAt,
  );

/**
 * `inbound` was used: the same node's older links are removed. Never fails; the link works
 * either way, and an old one left behind is removed by hand.
 */
export const supersedeOlderInboundLinks = (
  deps: InboundLinkRemovalDeps,
  inbound: NodeLinkInbound,
): Effect.Effect<void> =>
  deps.store.listInbound.pipe(
    Effect.map((all) => supersededBy(all, inbound).map((link) => link.linkId)),
    Effect.flatMap((linkIds) => removeInboundLinks(deps, linkIds)),
    Effect.asVoid,
    Effect.catch((cause) => Effect.logWarning("node-links.supersede-failed", { cause })),
  );

/** Hub-only links never exchange a direct session token. The first verified
 * channel confirms the invitation instead. Do not mark a replacement record
 * or recreate a link the owner revoked while the write was waiting. */
export const noteVerifiedHubLink = (
  deps: InboundLinkRemovalDeps & { readonly store: Pick<NodeLinkStoreShape, "updateInbound"> },
  inbound: NodeLinkInbound,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (!inbound.peerLinkKey) return;
    if (!inbound.redeemedAt) {
      const confirmed = { ...inbound, redeemedAt: DateTime.formatIso(yield* DateTime.now) };
      const current = yield* deps.store.updateInbound(inbound.linkId, (link) =>
        link === inbound ? confirmed : link,
      );
      if (current !== confirmed) return;
    }
    yield* supersedeOlderInboundLinks(deps, inbound);
  }).pipe(Effect.catch((cause) => Effect.logWarning("node-links.redeem-note-failed", { cause })));
