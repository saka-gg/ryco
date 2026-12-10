import { assert, expect, it } from "@effect/vitest";
import { type OrchestrationCommand, OrchestrationThreadShell, ThreadId } from "@ryco/contracts";
import type { AuthRpcError } from "@ryco/contracts";
import { GUEST_SHARE_WS_METHODS, type GuestShareRpcError } from "@ryco/contracts/guest-share";
import { Effect, Exit, Layer, Option, Schema, Stream } from "effect";

import { GuestShareService, type GuestShareServiceShape } from "../guestShare/GuestShareService.ts";
import { makeGuestShareService } from "../guestShare/GuestShareServiceImpl.ts";
import type { GuestPrincipal } from "../guestShare/GuestShareStore.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ServerRuntimeStartup } from "../serverRuntimeStartup.ts";
import { approvedGuestMessageText, makeGuestShareHandlers } from "./guestShareRpcHandlers.ts";
import type { RpcPrincipal } from "./RpcPrincipal.ts";

const THREAD = ThreadId.make("thread-shared");

const owner: RpcPrincipal = {
  transport: "direct",
  role: "owner",
  scopeId: "owner-session",
  canManageLocalAccess: true,
};
const viewer: RpcPrincipal = { ...owner, role: "viewer", canManageLocalAccess: false };
const relayOperator: RpcPrincipal = {
  transport: "relay",
  role: "operator",
  scopeId: "channel",
  canManageLocalAccess: false,
};

const thread = Schema.decodeUnknownSync(OrchestrationThreadShell)({
  id: THREAD,
  projectId: "project-1",
  title: "Shared thread",
  modelSelection: { instanceId: "claude", model: "claude-opus-5-5" },
  runtimeMode: "approval-required",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  latestTurn: null,
  createdAt: "2026-12-09T10:00:00.000Z",
  updatedAt: "2026-12-09T10:00:00.000Z",
  archivedAt: null,
  session: null,
  latestUserMessageAt: null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  hasActionableProposedPlan: false,
});

const setup = (options: { readonly failDispatch?: boolean } = {}) =>
  Effect.gen(function* () {
    const dispatched: Array<OrchestrationCommand> = [];
    const guests = yield* makeGuestShareService();
    const services = Layer.mergeAll(
      Layer.succeed(GuestShareService, guests),
      Layer.mock(ProjectionSnapshotQuery)({
        getThreadShellById: () => Effect.succeed(Option.some(thread)),
      }),
      Layer.mock(OrchestrationEngineService)({
        bootSequence: 0,
        dispatch: (command) =>
          options.failDispatch
            ? Effect.die(new Error("dispatch failed"))
            : Effect.sync(() => {
                dispatched.push(command);
                return { sequence: dispatched.length };
              }),
      }),
      Layer.mock(ServerRuntimeStartup)({ enqueueCommand: (effect) => effect }),
    );
    const build = (principal: RpcPrincipal) =>
      makeGuestShareHandlers(principal).pipe(Effect.provide(services));
    return { guests, dispatched, build };
  });

const proposeAsGuest = (guests: GuestShareServiceShape, token: string, text: string) =>
  Effect.gen(function* () {
    const joined = yield* guests.join(token, "Ada");
    if (!joined.ok) return assert.fail("join refused");
    const principal: GuestPrincipal = joined.principal;
    const proposed = yield* guests.propose(principal, text);
    if (!proposed.ok) return assert.fail("propose refused");
    return proposed.proposal;
  });

it.effect("refuses every guest-sharing RPC to a viewer or an operator", () =>
  Effect.gen(function* () {
    const { build, dispatched } = yield* setup();
    for (const principal of [viewer, relayOperator]) {
      const handlers = yield* build(principal);
      const calls = [
        handlers[GUEST_SHARE_WS_METHODS.create]({ threadId: THREAD, expiresInMinutes: 60 }),
        handlers[GUEST_SHARE_WS_METHODS.revoke]({ shareId: "s" }),
        handlers[GUEST_SHARE_WS_METHODS.revokeAll]({ threadId: THREAD }),
        handlers[GUEST_SHARE_WS_METHODS.removeGuest]({ shareId: "s", guestId: "g" }),
        handlers[GUEST_SHARE_WS_METHODS.decideMessage]({
          shareId: "s",
          proposalId: "p",
          decision: "approve",
        }),
        Stream.runCollect(handlers[GUEST_SHARE_WS_METHODS.subscribe]({ threadId: THREAD })),
      ] as ReadonlyArray<Effect.Effect<unknown, AuthRpcError | GuestShareRpcError>>;
      for (const call of calls) {
        const exit = yield* Effect.exit(call);
        assert.isTrue(Exit.isFailure(exit));
        expect(JSON.stringify(exit)).toContain("AuthRpcError");
      }
    }
    expect(dispatched).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("revokes every link of a thread for its owner", () =>
  Effect.gen(function* () {
    const { build, guests } = yield* setup();
    const handlers = yield* build(owner);
    const first = yield* handlers[GUEST_SHARE_WS_METHODS.create]({
      threadId: THREAD,
      expiresInMinutes: 60,
    });
    yield* handlers[GUEST_SHARE_WS_METHODS.create]({ threadId: THREAD, expiresInMinutes: 60 });
    expect((yield* guests.threadState(THREAD)).shares).toHaveLength(2);
    expect(yield* handlers[GUEST_SHARE_WS_METHODS.revokeAll]({ threadId: THREAD })).toEqual({
      revoked: 2,
    });
    expect((yield* guests.threadState(THREAD)).shares).toEqual([]);
    expect(yield* guests.join(first.token, "Ada")).toMatchObject({ ok: false, reason: "revoked" });
    expect(yield* handlers[GUEST_SHARE_WS_METHODS.revokeAll]({ threadId: THREAD })).toEqual({
      revoked: 0,
    });
  }).pipe(Effect.scoped),
);

it.effect("queues an approved guest message as the owner's, attributed to the guest", () =>
  Effect.gen(function* () {
    const { build, dispatched, guests } = yield* setup();
    const handlers = yield* build(owner);
    const created = yield* handlers[GUEST_SHARE_WS_METHODS.create]({
      threadId: THREAD,
      expiresInMinutes: 60,
    });
    expect(created.token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    const proposal = yield* proposeAsGuest(guests, created.token, "/compact please");
    // Proposing reaches nothing: no command, no turn.
    expect(dispatched).toEqual([]);

    yield* handlers[GUEST_SHARE_WS_METHODS.decideMessage]({
      shareId: created.share.shareId,
      proposalId: proposal.proposalId,
      decision: "approve",
    });
    expect(dispatched).toHaveLength(1);
    const command = dispatched[0]!;
    assert.strictEqual(command.type, "thread.queue.add");
    if (command.type !== "thread.queue.add") return;
    expect(command).toMatchObject({
      threadId: THREAD,
      author: "user",
      entry: {
        messageId: `guest-${proposal.proposalId}`,
        attachments: [],
        modelSelection: thread.modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
      },
    });
    // Never a bare slash command: the text starts with the attribution.
    expect(command.entry.text).toBe(approvedGuestMessageText("Ada", "/compact please"));
    expect(command.entry.text.startsWith("/")).toBe(false);

    const again = yield* Effect.exit(
      handlers[GUEST_SHARE_WS_METHODS.decideMessage]({
        shareId: created.share.shareId,
        proposalId: proposal.proposalId,
        decision: "approve",
      }),
    );
    assert.isTrue(Exit.isFailure(again));
    expect(dispatched).toHaveLength(1);
  }).pipe(Effect.scoped),
);

it.effect("sends nothing for a rejected guest message", () =>
  Effect.gen(function* () {
    const { build, dispatched, guests } = yield* setup();
    const handlers = yield* build(owner);
    const created = yield* handlers[GUEST_SHARE_WS_METHODS.create]({
      threadId: THREAD,
      expiresInMinutes: 60,
    });
    const proposal = yield* proposeAsGuest(guests, created.token, "delete everything");
    yield* handlers[GUEST_SHARE_WS_METHODS.decideMessage]({
      shareId: created.share.shareId,
      proposalId: proposal.proposalId,
      decision: "reject",
    });
    expect(dispatched).toEqual([]);
    const state = yield* guests.threadState(THREAD);
    expect(state.shares[0]!.proposals[0]).toMatchObject({ status: "rejected" });
  }).pipe(Effect.scoped),
);

it.effect("keeps a message waiting when queueing its approval fails", () =>
  Effect.gen(function* () {
    const { build, guests } = yield* setup({ failDispatch: true });
    const handlers = yield* build(owner);
    const created = yield* handlers[GUEST_SHARE_WS_METHODS.create]({
      threadId: THREAD,
      expiresInMinutes: 60,
    });
    const proposal = yield* proposeAsGuest(guests, created.token, "hello");
    const exit = yield* Effect.exit(
      handlers[GUEST_SHARE_WS_METHODS.decideMessage]({
        shareId: created.share.shareId,
        proposalId: proposal.proposalId,
        decision: "approve",
      }),
    );
    assert.isTrue(Exit.isFailure(exit));
    const state = yield* guests.threadState(THREAD);
    expect(state.shares[0]!.proposals[0]).toMatchObject({ status: "pending" });
  }).pipe(Effect.scoped),
);

it.effect("streams the owner's view of a thread's links, guests and waiting messages", () =>
  Effect.gen(function* () {
    const { build, guests } = yield* setup();
    const handlers = yield* build(owner);
    const created = yield* handlers[GUEST_SHARE_WS_METHODS.create]({
      threadId: THREAD,
      expiresInMinutes: 60,
    });
    const first = yield* handlers[GUEST_SHARE_WS_METHODS.subscribe]({ threadId: THREAD }).pipe(
      Stream.take(1),
      Stream.runCollect,
    );
    expect(first[0]!.shares.map((share) => share.shareId)).toEqual([created.share.shareId]);
    // The owner's view never carries the link secret.
    expect(JSON.stringify(first)).not.toContain(created.token);
    yield* handlers[GUEST_SHARE_WS_METHODS.revoke]({ shareId: created.share.shareId });
    const after = yield* handlers[GUEST_SHARE_WS_METHODS.subscribe]({ threadId: THREAD }).pipe(
      Stream.take(1),
      Stream.runCollect,
    );
    expect(after[0]!.shares).toEqual([]);
    expect(guests).toBeDefined();
  }).pipe(Effect.scoped),
);
