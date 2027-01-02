/**
 * Project bots over the real engine, projections and database: what every read says about a bot and
 * its threads, after a restart and after an upgrade too. A restart is a second system over the same
 * file. The decider's rules have their own suite (decider.projectBot.test.ts).
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  MessageId,
  type OrchestrationCommand,
  type ProjectBot,
  ProjectId,
  ProviderInstanceId,
  type ThreadBotMembership,
  ThreadId,
} from "@ryco/contracts";
import { Effect, Layer, ManagedRuntime, Option } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { ServerConfig } from "../config.ts";
import { OrchestrationCommandReceiptRepositoryLive } from "../persistence/Layers/OrchestrationCommandReceipts.ts";
import { OrchestrationEventStoreLive } from "../persistence/Layers/OrchestrationEventStore.ts";
import { makeSqlitePersistenceLive } from "../persistence/Layers/Sqlite.ts";
import { compatibilityRepairMarker } from "../persistence/Migrations.ts";
import { RepositoryIdentityResolverLive } from "../project/Layers/RepositoryIdentityResolver.ts";
import { ProjectAvatarStore } from "../project/Services/ProjectAvatarStore.ts";
import { OrchestrationEngineLive } from "./Layers/OrchestrationEngine.ts";
import { OrchestrationProjectionPipelineLive } from "./Layers/ProjectionPipeline.ts";
import { OrchestrationProjectionSnapshotQueryLive } from "./Layers/ProjectionSnapshotQuery.ts";
import { OrchestrationEngineService } from "./Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "./Services/ProjectionSnapshotQuery.ts";
import * as ThreadBackgroundLiveness from "./ThreadBackgroundLiveness.ts";
import * as ThreadSessionModelSelections from "./ThreadSessionModelSelections.ts";

const PROJECT = ProjectId.make("project");
const BOT = ThreadId.make("bot");
const CHAT = ThreadId.make("chat");
const ARCHIVED = ThreadId.make("archived");
const OWN = ThreadId.make("own");
const AT = "2027-01-02T12:00:00.000Z";

let serial = 0;
const id = () => CommandId.make(`command-${++serial}`);

async function startSystem(databasePath: string) {
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      OrchestrationEngineLive.pipe(
        Layer.provide(OrchestrationProjectionSnapshotQueryLive),
        Layer.provide(OrchestrationProjectionPipelineLive),
      ),
      OrchestrationProjectionSnapshotQueryLive,
    ).pipe(
      Layer.provideMerge(ThreadBackgroundLiveness.layer),
      Layer.provideMerge(ThreadSessionModelSelections.layer),
      Layer.provide(Layer.mock(ProjectAvatarStore)({})),
      Layer.provide(OrchestrationEventStoreLive),
      Layer.provide(OrchestrationCommandReceiptRepositoryLive),
      Layer.provide(RepositoryIdentityResolverLive),
      Layer.provideMerge(makeSqlitePersistenceLive(databasePath)),
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "ryco-bots-" })),
      Layer.provideMerge(NodeServices.layer),
    ),
  );
  const engine = await runtime.runPromise(Effect.service(OrchestrationEngineService));
  const snapshots = await runtime.runPromise(Effect.service(ProjectionSnapshotQuery));
  const sql = await runtime.runPromise(Effect.service(SqlClient.SqlClient));
  const run = <A, E>(effect: Effect.Effect<A, E>) => runtime.runPromise(effect);
  return {
    sql,
    run,
    dispatch: (command: OrchestrationCommand) => run(engine.dispatch(command)),
    /** What each read says: the project's bot, and the threads that are with it. */
    reads: async () => {
      const [shell, snapshot, stubbed, full, command] = await run(
        Effect.all([
          snapshots.getProjectShellById(PROJECT),
          snapshots.getShellSnapshot(),
          snapshots.getStubbedShellSnapshot!(),
          snapshots.getSnapshot(),
          snapshots.getCommandReadModel(),
        ]),
      );
      const members = (
        threads: ReadonlyArray<{
          readonly id: ThreadId;
          readonly withBot?: ThreadBotMembership | undefined;
        }>,
      ) =>
        threads
          .filter((thread) => thread.withBot !== undefined)
          .map((thread) => thread.id)
          .toSorted();
      const botOf = (projects: ReadonlyArray<{ readonly bot?: ProjectBot | null | undefined }>) =>
        projects[0]!.bot ?? null;
      const shells = await Promise.all(
        [BOT, CHAT, ARCHIVED, OWN].map(async (threadId) =>
          Option.getOrThrow(await run(snapshots.getThreadShellById(threadId))),
        ),
      );
      const details = await Promise.all(
        [BOT, CHAT, ARCHIVED, OWN].map(async (threadId) =>
          Option.getOrThrow(await run(snapshots.getThreadDetailById(threadId))),
        ),
      );
      return {
        bots: [
          Option.getOrThrow(shell).bot ?? null,
          ...[snapshot, stubbed, full, command].map(({ projects }) => botOf(projects)),
        ],
        members: [
          members(shells),
          members(details),
          members(snapshot.threads),
          members([...stubbed.threads, ...stubbed.archivedThreadStubs]),
          members(full.threads),
          members(command.threads),
        ],
      };
    },
    stop: () => runtime.dispose(),
  };
}
type System = Awaited<ReturnType<typeof startSystem>>;

let directory: string;
let system: System;
const restart = async () => {
  await system.stop();
  system = await startSystem(path.join(directory, "state.sqlite"));
};
const expectReads = async (bot: ProjectBot | null, members: ReadonlyArray<ThreadId>) => {
  const reads = await system.reads();
  expect(reads.bots).toEqual(Array.from({ length: 5 }, () => bot));
  expect(reads.members).toEqual(Array.from({ length: 6 }, () => members));
};
const join = (threadId: ThreadId) =>
  system.dispatch({
    type: "thread.bot-membership.set",
    commandId: id(),
    threadId,
    member: true,
  });

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), "ryco-bots-"));
  system = await startSystem(path.join(directory, "state.sqlite"));
  await system.dispatch({
    type: "project.create",
    commandId: id(),
    projectId: PROJECT,
    title: "Project",
    workspaceRoot: directory,
    projectMetadataDir: ".ryco",
    createdAt: AT,
  });
  for (const threadId of [BOT, CHAT, ARCHIVED, OWN]) {
    await system.dispatch({
      type: "thread.create",
      commandId: id(),
      threadId,
      projectId: PROJECT,
      title: threadId,
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdAt: AT,
    });
  }
  // Only a chat with a message can be archived.
  for (const threadId of [BOT, ARCHIVED]) {
    await system.dispatch({
      type: "thread.turn.start",
      commandId: id(),
      threadId,
      message: {
        messageId: MessageId.make(`message-${threadId}`),
        role: "user",
        text: "Hello",
        attachments: [],
      },
      runtimeMode: "full-access",
      interactionMode: "default",
      createdAt: AT,
    });
  }
});
afterEach(async () => {
  await system.stop();
  await fs.rm(directory, { recursive: true, force: true });
});

describe("project bots in the database", () => {
  it("says the same everywhere, after a restart too, and forgets it with the bot", async () => {
    await expectReads(null, []);
    const set = {
      type: "project.bot.set",
      commandId: id(),
      projectId: PROJECT,
      threadId: BOT,
      maxConcurrent: 2,
    } as const;
    const first = await system.dispatch(set);
    // A client that lost the answer sends the command again.
    expect(await system.dispatch(set)).toEqual(first);
    await join(CHAT);
    await join(ARCHIVED);
    await system.dispatch({ type: "thread.archive", commandId: id(), threadId: ARCHIVED });
    const bot = (await system.reads()).bots[0]!;
    expect(bot).toMatchObject({ threadId: BOT, paused: false, maxConcurrent: 2 });
    await expectReads(bot, [ARCHIVED, CHAT]);

    // Other changes of the project and of a thread keep both.
    await system.dispatch({
      type: "project.meta.update",
      commandId: id(),
      projectId: PROJECT,
      title: "Renamed",
    });
    await system.dispatch({
      type: "thread.meta.update",
      commandId: id(),
      threadId: CHAT,
      title: "Renamed",
    });
    await expectReads(bot, [ARCHIVED, CHAT]);
    await restart();
    await expectReads(bot, [ARCHIVED, CHAT]);

    await system.dispatch({ type: "project.bot.remove", commandId: id(), projectId: PROJECT });
    await expectReads(null, []);
    await restart();
    await expectReads(null, []);
  });

  it("accepts asking for what already holds, from another client too", async () => {
    const remove = () =>
      system.dispatch({ type: "project.bot.remove", commandId: id(), projectId: PROJECT });
    const set = () =>
      system.dispatch({
        type: "project.bot.set",
        commandId: id(),
        projectId: PROJECT,
        threadId: BOT,
      });
    const leave = () =>
      system.dispatch({
        type: "thread.bot-membership.set",
        commandId: id(),
        threadId: CHAT,
        member: false,
      });
    await remove();
    await set();
    const [bot] = (await system.reads()).bots;
    await set();
    await join(CHAT);
    await join(CHAT);
    await expectReads(bot!, [CHAT]);
    await leave();
    await leave();
    await expectReads(bot!, []);
    await remove();
    await remove();
    await expectReads(null, []);
  });

  it("upgrades a database from before bots, whose chats can then join one", async () => {
    // The same file as an older release left it: no columns, no record of the migration.
    const { sql } = system;
    await system.run(
      Effect.all([
        sql`ALTER TABLE projection_projects DROP COLUMN bot_json`,
        sql`ALTER TABLE projection_threads DROP COLUMN with_bot_json`,
        sql`DELETE FROM effect_sql_migrations WHERE migration_id >= 116`,
        sql`DELETE FROM ryco_compatibility_repairs
            WHERE repair_key = ${compatibilityRepairMarker("project-bots")}`,
      ]),
    );
    await restart();
    await expectReads(null, []);
    await system.dispatch({
      type: "project.bot.set",
      commandId: id(),
      projectId: PROJECT,
      threadId: BOT,
    });
    await join(OWN);
    await restart();
    const [bot] = (await system.reads()).bots;
    await expectReads(bot!, [OWN]);

    // Archiving its chat ends the bot in the same commit, project and threads together.
    await system.dispatch({ type: "thread.archive", commandId: id(), threadId: BOT });
    await expectReads(null, []);
  });

  it("still loads a project and a thread a later release wrote more about", async () => {
    await system.dispatch({
      type: "project.bot.set",
      commandId: id(),
      projectId: PROJECT,
      threadId: BOT,
    });
    await join(CHAT);
    const { sql } = system;
    await system.run(
      Effect.all([
        sql`UPDATE projection_projects SET bot_json = '{"bots":[]}'`,
        sql`UPDATE projection_threads SET with_bot_json = '{"bots":[]}' WHERE thread_id = ${CHAT}`,
      ]),
    );
    await restart();
    // No bot it could name; the thread is still one of a bot's.
    await expectReads(null, [CHAT]);
  });
});
