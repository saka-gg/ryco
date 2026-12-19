/**
 * The real orchestration engine over a home's `userdata/state.sqlite`, for scripts that write
 * fixture history (`generate-fixture-home.ts`, `measure-reconnect-catch-up.ts`). Commands go
 * through the engine and the projection pipeline exactly as a running server dispatches them, so
 * events, projections and projector cursors stay consistent and a server boots on the result
 * without repairs. Opening an existing home appends to its log; never open a home a running
 * server holds.
 */
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { CommandId, type OrchestrationCommand } from "@ryco/contracts";
import { Effect, Layer, ManagedRuntime, References } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { ServerConfig } from "../src/config.ts";
import { OrchestrationEngineLive } from "../src/orchestration/Layers/OrchestrationEngine.ts";
import { OrchestrationProjectionPipelineLive } from "../src/orchestration/Layers/ProjectionPipeline.ts";
import { OrchestrationProjectionSnapshotQueryLive } from "../src/orchestration/Layers/ProjectionSnapshotQuery.ts";
import { OrchestrationEngineService } from "../src/orchestration/Services/OrchestrationEngine.ts";
import * as ThreadBackgroundLiveness from "../src/orchestration/ThreadBackgroundLiveness.ts";
import { OrchestrationCommandReceiptRepositoryLive } from "../src/persistence/Layers/OrchestrationCommandReceipts.ts";
import { OrchestrationEventStoreLive } from "../src/persistence/Layers/OrchestrationEventStore.ts";
import { makeSqlitePersistenceLive } from "../src/persistence/Layers/Sqlite.ts";
import { RepositoryIdentityResolverLive } from "../src/project/Layers/RepositoryIdentityResolver.ts";
import { ProjectAvatarStore } from "../src/project/Services/ProjectAvatarStore.ts";

const MockProjectAvatarStoreLive = Layer.succeed(ProjectAvatarStore, {
  write: () => Effect.die("ProjectAvatarStore.write is not used by fixture scripts"),
  read: () => Effect.succeed(null),
  remove: () => Effect.void,
});

export interface FixtureEngine {
  readonly dbPath: string;
  /** Dispatches one command (its `commandId` filled in when absent) and waits for it. */
  readonly dispatch: (command: Record<string, unknown>, commandId?: string) => Promise<void>;
  /** Runs one SQL statement against the home's database. */
  readonly query: <Row extends object>(
    run: (sql: SqlClient.SqlClient) => Effect.Effect<ReadonlyArray<Row>, SqlError>,
  ) => Promise<ReadonlyArray<Row>>;
  /**
   * Settles the provider hand-offs the history left open, checkpoints the WAL into the
   * database file and releases the runtime. No provider reactor runs here, so every turn start
   * would stay an open intent (`provider_effect_intents`, only a provider hand-off marks it
   * dispatched) and the server's startup recovery would append a "Message was not sent"
   * activity per turn. Fixture history is settled history: a provider took every turn.
   */
  readonly close: () => Promise<void>;
}

export interface FixtureEngineOptions {
  /**
   * Prefix of generated command ids. The engine treats a repeated command id as already
   * handled, so a script that reopens a home must pass a prefix of its own.
   */
  readonly commandIdPrefix?: string;
  /** Log warnings and errors only (no migration progress); for scripts that print a report. */
  readonly quiet?: boolean;
}

export async function openFixtureEngine(
  home: string,
  options: FixtureEngineOptions = {},
): Promise<FixtureEngine> {
  const commandIdPrefix = options.commandIdPrefix ?? "fixture-command";
  const out = resolve(home);
  const stateDir = join(out, "userdata");
  mkdirSync(stateDir, { recursive: true });
  const dbPath = join(stateDir, "state.sqlite");
  const layer = Layer.mergeAll(
    OrchestrationEngineLive.pipe(
      Layer.provide(OrchestrationProjectionSnapshotQueryLive),
      Layer.provide(OrchestrationProjectionPipelineLive),
    ),
  ).pipe(
    Layer.provide(ThreadBackgroundLiveness.layer),
    Layer.provide(MockProjectAvatarStoreLive),
    Layer.provide(OrchestrationEventStoreLive),
    Layer.provide(OrchestrationCommandReceiptRepositoryLive),
    Layer.provide(RepositoryIdentityResolverLive),
    // No checkpoint worker: the wal_checkpoint(TRUNCATE) in `close` must not race it for the lock.
    Layer.provideMerge(makeSqlitePersistenceLive(dbPath, { checkpointWorker: false })),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), out)),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(
      options.quiet === true ? Layer.succeed(References.MinimumLogLevel, "Warn") : Layer.empty,
    ),
  );
  const runtime = ManagedRuntime.make(layer);
  const engine = await runtime.runPromise(Effect.service(OrchestrationEngineService));
  const sql = await runtime.runPromise(Effect.service(SqlClient.SqlClient));
  let commandSerial = 0;
  return {
    dbPath,
    dispatch: async (command, commandId) => {
      try {
        await runtime.runPromise(
          engine.dispatch({
            ...command,
            commandId: CommandId.make(commandId ?? `${commandIdPrefix}-${(commandSerial += 1)}`),
          } as unknown as OrchestrationCommand),
        );
      } catch (cause) {
        throw new Error(`Fixture command ${String(command.type)} failed`, { cause });
      }
    },
    query: (run) => runtime.runPromise(run(sql).pipe(Effect.orDie)),
    close: async () => {
      await runtime.runPromise(sql`DELETE FROM provider_effect_intents`);
      await runtime.runPromise(sql`PRAGMA wal_checkpoint(TRUNCATE)`);
      await runtime.dispose();
    },
  };
}
