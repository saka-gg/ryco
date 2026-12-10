/**
 * The owner's guest-sharing RPCs (`WsGuestShareRpcGroup`): create a link for one
 * thread, watch its links, guests and proposals, revoke one link or all of a
 * thread's, remove a guest, and approve or reject a proposed message. Owner-only, reads included
 * (`rpcAccessPolicy.ts`).
 *
 * Approving is the only way a guest's words reach the agent: it queues the
 * text, attributed to the guest, in the thread's own follow-up queue as the
 * owner's message, sent with the thread's current model and modes when the
 * thread is idle. A guest has no path to the queue, to a turn, or to an
 * approval or question answer.
 *
 * @module ws/guestShareRpc
 */
import { randomUUID } from "node:crypto";

import { CommandId, MessageId, type ThreadId } from "@ryco/contracts";
import {
  GUEST_SHARE_WS_METHODS,
  GuestShareRpcError,
  type GuestShareThreadState,
  WsGuestShareRpcGroup,
} from "@ryco/contracts/guest-share";
import { Effect, Layer, Option, Stream } from "effect";
import { RpcSerialization } from "effect/rpc";

import { authorizeRpcPrincipal } from "../auth/wsAuthorization.ts";
import { type GuestShareNotSaved, GuestShareService } from "../guestShare/GuestShareService.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ServerRuntimeStartup } from "../serverRuntimeStartup.ts";
import { rpcAccessFor } from "./RpcAccessPolicy.ts";
import { type RpcPrincipal, rpcPrincipalOwnerKey } from "./RpcPrincipal.ts";

const fail = (message: string) => Effect.fail(new GuestShareRpcError({ message }));

/** A revocation that holds now but was not written, so a restart would bring the link back. */
const notSaved = <A, R>(effect: Effect.Effect<A, GuestShareNotSaved, R>) =>
  effect.pipe(
    Effect.catchTag("GuestShareNotSaved", () =>
      fail(
        "Done on this node, but it could not be saved and would be undone by a restart. Try again.",
      ),
    ),
  );

/** The text the agent receives for an approved guest message. */
export const approvedGuestMessageText = (guestName: string, text: string) =>
  `[Message from guest "${guestName}", approved by the thread's owner]\n\n${text}`;

export const makeGuestShareHandlers = (principal: RpcPrincipal) =>
  Effect.gen(function* () {
    // Optional so a server built without guest sharing refuses these RPCs instead of failing to
    // build the socket.
    const service = yield* Effect.serviceOption(GuestShareService);
    const query = yield* ProjectionSnapshotQuery;
    const engine = yield* OrchestrationEngineService;
    const startup = yield* ServerRuntimeStartup;

    /** The owner check, then the service; every handler starts here. */
    const access = (method: string) =>
      authorizeRpcPrincipal(principal, rpcAccessFor(method), method).pipe(
        Effect.andThen(
          Option.match(service, {
            onNone: () => fail("Guest sharing is not available on this node."),
            onSome: (guests) => Effect.succeed(guests),
          }),
        ),
      );

    const liveThread = (threadId: ThreadId) =>
      query.getThreadShellById(threadId).pipe(
        Effect.orElseSucceed(() => Option.none()),
        Effect.map((shell) => Option.filter(shell, (thread) => thread.archivedAt === null)),
      );

    return WsGuestShareRpcGroup.of({
      [GUEST_SHARE_WS_METHODS.create]: (input) =>
        Effect.gen(function* () {
          const guests = yield* access(GUEST_SHARE_WS_METHODS.create);
          if (Option.isNone(yield* liveThread(input.threadId))) {
            return yield* fail("Only an open thread can be shared.");
          }
          const created = yield* guests
            .create(
              input.threadId,
              input.expiresInMinutes * 60_000,
              rpcPrincipalOwnerKey(principal),
            )
            .pipe(
              Effect.catchTag("GuestShareNotSaved", () =>
                fail("The guest link could not be saved. Try again."),
              ),
            );
          if (!created.ok) {
            return yield* fail(
              "This thread or this node already has as many guest links as it allows.",
            );
          }
          return { share: created.share, token: created.token };
        }),

      [GUEST_SHARE_WS_METHODS.subscribe]: (input) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const guests = yield* access(GUEST_SHARE_WS_METHODS.subscribe);
            const changes = yield* guests.subscribeChanges;
            let last = "";
            const current = guests.threadState(input.threadId).pipe(
              Effect.map((state) => {
                const encoded = JSON.stringify(state);
                if (encoded === last) return [] as Array<GuestShareThreadState>;
                last = encoded;
                return [state];
              }),
            );
            return Stream.concat(
              Stream.fromEffect(current),
              changes.pipe(
                Stream.filter((threadId) => threadId === input.threadId),
                Stream.mapEffect(() => current),
              ),
            ).pipe(Stream.flatMap((states) => Stream.fromIterable(states)));
          }),
        ),

      [GUEST_SHARE_WS_METHODS.revoke]: (input) =>
        access(GUEST_SHARE_WS_METHODS.revoke).pipe(
          Effect.flatMap((guests) => guests.revoke(input.shareId).pipe(notSaved)),
          Effect.map((changed) => ({ changed })),
        ),

      [GUEST_SHARE_WS_METHODS.revokeAll]: (input) =>
        access(GUEST_SHARE_WS_METHODS.revokeAll).pipe(
          Effect.flatMap((guests) => guests.revokeThread(input.threadId).pipe(notSaved)),
          Effect.map((revoked) => ({ revoked })),
        ),

      [GUEST_SHARE_WS_METHODS.removeGuest]: (input) =>
        access(GUEST_SHARE_WS_METHODS.removeGuest).pipe(
          Effect.flatMap((guests) =>
            guests.removeGuest(input.shareId, input.guestId).pipe(notSaved),
          ),
          Effect.map((changed) => ({ changed })),
        ),

      [GUEST_SHARE_WS_METHODS.decideMessage]: (input) =>
        Effect.gen(function* () {
          const guests = yield* access(GUEST_SHARE_WS_METHODS.decideMessage);
          const decided = yield* guests.decide(input.shareId, input.proposalId, input.decision);
          if (!decided.ok) {
            return yield* fail(
              decided.reason === "already_decided"
                ? "This guest message was already decided."
                : "This guest message or its link no longer exists.",
            );
          }
          if (input.decision === "reject") return { changed: true };
          const queue = Effect.gen(function* () {
            const thread = yield* liveThread(decided.threadId);
            if (Option.isNone(thread)) return false;
            yield* startup.enqueueCommand(
              engine.dispatch({
                type: "thread.queue.add",
                // The owner's own decision: a person's command, not the node's.
                commandId: CommandId.make(`guest-share-approval:${randomUUID()}`),
                threadId: decided.threadId,
                author: "user",
                entry: {
                  // Idempotent on the message id: the proposal is queued at most once.
                  messageId: MessageId.make(`guest-${decided.proposal.proposalId}`),
                  text: approvedGuestMessageText(decided.proposal.guestName, decided.proposal.text),
                  attachments: [],
                  modelSelection: thread.value.modelSelection,
                  runtimeMode: thread.value.runtimeMode,
                  interactionMode: thread.value.interactionMode,
                  ...(thread.value.tokenMode === undefined
                    ? {}
                    : { tokenMode: thread.value.tokenMode }),
                },
                createdAt: new Date().toISOString(),
              }),
            );
            return true;
          });
          const queued = yield* queue.pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("queueing an approved guest message failed", { cause }).pipe(
                Effect.as(false),
              ),
            ),
          );
          if (!queued) {
            yield* guests.undoDecision(decided.threadId, decided.undo);
            return yield* fail("The message could not be queued. It is still waiting.");
          }
          return { changed: true };
        }),
    });
  });

export const makeGuestShareWsRpcLayer = (principal: RpcPrincipal) =>
  WsGuestShareRpcGroup.toLayer(makeGuestShareHandlers(principal)).pipe(
    Layer.provideMerge(RpcSerialization.layerJson),
  );
