import {
  ContextHandoffId,
  MessageId,
  ProviderInstanceId,
  RuntimeSessionId,
  ThreadId,
} from "@ryco/contracts";
import { assert, it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { ContextHandoffRepositoryLive } from "../../persistence/Layers/ContextHandoffs.ts";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import {
  ContextHandoffRepository,
  makeRequestedContextHandoffRecord,
} from "../../persistence/Services/ContextHandoffs.ts";
import { ContextHandoffCoordinator } from "../Services/ContextHandoffCoordinator.ts";
import {
  type ContextHandoffCoordinatorModule,
  makeContextHandoffCoordinatorDeferred,
} from "./ContextHandoffCoordinatorDeferred.ts";

const layer = it.layer(
  ContextHandoffRepositoryLive.pipe(Layer.provideMerge(SqlitePersistenceMemory)),
);

const createdAt = "2026-12-10T00:00:00.000Z";

/** A stand-in for `ContextHandoffCoordinator.ts` that counts loads and recoveries. */
const fakeModule = () => {
  const counts = { loads: 0, recoveries: 0 };
  const module: ContextHandoffCoordinatorModule<never> = {
    makeContextHandoffCoordinator: Effect.succeed(
      ContextHandoffCoordinator.of({
        processTurnStart: () => Effect.void,
        recover: () =>
          Effect.sync(() => {
            counts.recoveries += 1;
          }),
        abandonUnstartedTurnStart: () => Effect.succeed("unrecognized"),
      }),
    ),
  };
  const load = async () => {
    counts.loads += 1;
    return module;
  };
  return { counts, load };
};

layer("ContextHandoffCoordinatorDeferred", (it) => {
  it.effect("loads nothing at a start that has no handoff left preparing or dispatching", () =>
    Effect.gen(function* () {
      const fake = fakeModule();
      const coordinator = yield* makeContextHandoffCoordinatorDeferred(fake.load);
      yield* coordinator.recover();
      assert.deepStrictEqual(fake.counts, { loads: 0, recoveries: 0 });
    }).pipe(Effect.scoped),
  );

  it.effect("loads the coordinator to recover a handoff an earlier process left preparing", () =>
    Effect.gen(function* () {
      const repository = yield* ContextHandoffRepository;
      const handoffId = ContextHandoffId.make("handoff-left-preparing");
      yield* repository.create(
        makeRequestedContextHandoffRecord({
          handoffId,
          threadId: ThreadId.make("thread-left-preparing"),
          sourceSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.6" },
          targetSelection: {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-fable-5",
          },
          sourceRuntimeSessionId: RuntimeSessionId.make("runtime-source"),
          firstMessageId: MessageId.make("message-1"),
          createdAt,
          updatedAt: createdAt,
        }),
      );
      assert.isTrue(
        yield* repository.compareAndSetStatus({
          handoffId,
          expectedStatus: "requested",
          nextStatus: "preparing",
          targetRuntimeSessionId: null,
          acceptedProviderTurnId: null,
          error: null,
          updatedAt: createdAt,
        }),
      );

      const fake = fakeModule();
      const coordinator = yield* makeContextHandoffCoordinatorDeferred(fake.load);
      yield* coordinator.recover();
      yield* coordinator.recover();
      assert.deepStrictEqual(fake.counts, { loads: 1, recoveries: 2 });
    }).pipe(Effect.scoped),
  );
});
