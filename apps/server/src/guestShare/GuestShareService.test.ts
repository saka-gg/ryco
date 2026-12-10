import { assert, it } from "@effect/vitest";
import { EventId, type OrchestrationEvent, ThreadId } from "@ryco/contracts";
import { Deferred, Effect, Layer, Option, Stream } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import Migration0108 from "../persistence/Migrations/108_GuestShareLinks.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import {
  GUEST_SHARE_ENDED_RETENTION_MS,
  makeGuestShareRepository,
} from "./GuestShareRepository.ts";
import { GuestShareService, GuestShareServiceLive } from "./GuestShareService.ts";
import { makeGuestShareService } from "./GuestShareServiceImpl.ts";
import { hashGuestToken } from "./guestShareTokens.ts";

const THREAD = ThreadId.make("thread-shared");
const OWNER = "direct:owner-pairing";
const HOUR = 60 * 60_000;

/** One node process on the database: its service lives as long as `use` runs. */
const withNode = <A, E>(
  use: (service: Effect.Success<ReturnType<typeof makeGuestShareService>>) => Effect.Effect<A, E>,
  now?: () => number,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const service = yield* makeGuestShareService(now === undefined ? { sql } : { sql, now });
      return yield* use(service);
    }),
  );

const createLink = (service: Effect.Success<ReturnType<typeof makeGuestShareService>>) =>
  service.create(THREAD, HOUR, OWNER).pipe(
    Effect.map((created) => {
      if (!created.ok) throw new Error(`create refused: ${created.reason}`);
      return created;
    }),
  );

const withDatabase = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
  Migration0108.pipe(Effect.andThen(effect), Effect.provide(NodeSqliteClient.layerMemory()));

it.effect("keeps links and guests across a restart, revoked ones revoked", () =>
  withDatabase(
    Effect.gen(function* () {
      const { link, revoked, guestToken } = yield* withNode((node) =>
        Effect.gen(function* () {
          const link = yield* createLink(node);
          const revoked = yield* createLink(node);
          const joined = yield* node.join(link.token, "Ada");
          if (!joined.ok) throw new Error("join refused");
          assert.isTrue(yield* node.revoke(revoked.share.shareId));
          return { link, revoked, guestToken: joined.guestToken };
        }),
      );

      yield* withNode((node) =>
        Effect.gen(function* () {
          const authenticated = yield* node.authenticate(guestToken);
          assert.isTrue(authenticated.ok);
          const again = yield* node.join(link.token, "Grace");
          assert.isTrue(again.ok);
          const refused = yield* node.join(revoked.token, "Eve");
          assert.deepStrictEqual(refused, { ok: false, reason: "revoked" });
          const state = yield* node.threadState(THREAD);
          assert.deepStrictEqual(
            state.shares.map((share) => share.shareId),
            [link.share.shareId],
          );
          assert.isNotNull(state.shares[0]!.lastUsedAt);
          assert.deepStrictEqual(
            state.shares[0]!.guests.map((guest) => guest.name),
            ["Ada", "Grace"],
          );
        }),
      );
    }),
  ),
);

it.effect("stores digests of secrets, never the secrets", () =>
  withDatabase(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { token, guestToken } = yield* withNode((node) =>
        Effect.gen(function* () {
          const link = yield* createLink(node);
          const joined = yield* node.join(link.token, "Ada");
          if (!joined.ok) throw new Error("join refused");
          return { token: link.token, guestToken: joined.guestToken };
        }),
      );
      const links = yield* sql<Record<string, unknown>>`SELECT * FROM guest_share_links`;
      const guests = yield* sql<Record<string, unknown>>`SELECT * FROM guest_share_guests`;
      const stored = JSON.stringify([links, guests]);
      assert.notInclude(stored, token);
      assert.notInclude(stored, guestToken);
      assert.strictEqual(links[0]!.token_hash, hashGuestToken(token));
      assert.strictEqual(links[0]!.created_by, OWNER);
      assert.strictEqual(links[0]!.relay_access, 0);
      assert.strictEqual(guests[0]!.token_hash, hashGuestToken(guestToken));
    }),
  ),
);

it.effect("revokes a removed thread's links in the database before the store loads", () =>
  withDatabase(
    Effect.gen(function* () {
      const token = yield* withNode((node) =>
        createLink(node).pipe(Effect.map((link) => link.token)),
      );
      yield* withNode((node) =>
        Effect.gen(function* () {
          assert.strictEqual(yield* node.revokeThread(THREAD), 1);
          assert.deepStrictEqual(yield* node.join(token, "Ada"), {
            ok: false,
            reason: "revoked",
          });
          assert.strictEqual(yield* node.revokeThread(THREAD), 0);
        }),
      );
    }),
  ),
);

it.effect("revokes a thread's links when the thread is archived", () =>
  withDatabase(
    Effect.gen(function* () {
      // The engine's one event, held until the link exists, whenever the reactor subscribes.
      const event = yield* Deferred.make<OrchestrationEvent>();
      const engine = Layer.mock(OrchestrationEngineService)({
        bootSequence: 0,
        streamDomainEvents: Stream.fromEffect(Deferred.await(event)),
      });
      const sql = yield* SqlClient.SqlClient;
      yield* Effect.gen(function* () {
        const node = yield* GuestShareService;
        const link = yield* createLink(node);
        const changes = yield* node.subscribeChanges;
        const archived: OrchestrationEvent = {
          sequence: 1,
          eventId: EventId.make("event-archived"),
          aggregateKind: "thread",
          aggregateId: THREAD,
          occurredAt: "2026-12-09T10:00:00.000Z",
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          type: "thread.archived",
          payload: {
            threadId: THREAD,
            archivedAt: "2026-12-09T10:00:00.000Z",
            updatedAt: "2026-12-09T10:00:00.000Z",
          },
        };
        yield* Deferred.succeed(event, archived);
        assert.deepStrictEqual(yield* Stream.runHead(changes), Option.some(THREAD));
        assert.deepStrictEqual((yield* node.threadState(THREAD)).shares, []);
        assert.deepStrictEqual(yield* node.join(link.token, "Ada"), {
          ok: false,
          reason: "revoked",
        });
      }).pipe(
        Effect.scoped,
        Effect.provide(
          GuestShareServiceLive.pipe(
            Layer.provide(engine),
            Layer.provide(Layer.succeed(SqlClient.SqlClient, sql)),
          ),
        ),
      );
    }),
  ),
);

it.effect("deletes links a day after they ended, with their guests", () =>
  withDatabase(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      let now = Date.parse("2026-12-09T10:00:00.000Z");
      yield* withNode(
        (node) =>
          Effect.gen(function* () {
            const ended = yield* createLink(node);
            yield* node.join(ended.token, "Ada");
            yield* node.revoke(ended.share.shareId);
            yield* createLink(node);
          }),
        () => now,
      );
      const repository = makeGuestShareRepository(sql);
      now += GUEST_SHARE_ENDED_RETENTION_MS - 1;
      assert.strictEqual(
        yield* repository.deleteEndedBefore(now - GUEST_SHARE_ENDED_RETENTION_MS),
        0,
      );
      now += 1;
      assert.strictEqual(
        yield* repository.deleteEndedBefore(now - GUEST_SHARE_ENDED_RETENTION_MS),
        1,
      );
      // The live link stays until its own expiry plus a day.
      const links = yield* sql<{ readonly n: number }>`SELECT COUNT(*) AS n FROM guest_share_links`;
      const guests = yield* sql<{
        readonly n: number;
      }>`SELECT COUNT(*) AS n FROM guest_share_guests`;
      assert.strictEqual(links[0]!.n, 1);
      assert.strictEqual(guests[0]!.n, 0);
    }),
  ),
);

it.effect("refuses a link it could not save, and keeps none of it", () =>
  withDatabase(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* withNode((node) =>
        Effect.gen(function* () {
          // Open the store, then take its table away.
          yield* node.threadState(THREAD);
          yield* sql`DROP TABLE guest_share_links`;
          const failed = yield* node.create(THREAD, HOUR, OWNER).pipe(Effect.flip);
          assert.strictEqual(failed._tag, "GuestShareNotSaved");
          assert.deepStrictEqual((yield* node.threadState(THREAD)).shares, []);
        }),
      );
    }),
  ),
);
