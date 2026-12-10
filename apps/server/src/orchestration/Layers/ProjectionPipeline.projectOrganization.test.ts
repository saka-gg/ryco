import { CommandId, EventId, ProjectId } from "@ryco/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";

import { ServerConfig } from "../../config.ts";
import { OrchestrationEventStoreLive } from "../../persistence/Layers/OrchestrationEventStore.ts";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import { OrchestrationEventStore } from "../../persistence/Services/OrchestrationEventStore.ts";
import { RepositoryIdentityResolverLive } from "../../project/Layers/RepositoryIdentityResolver.ts";
import { ProjectAvatarStore } from "../../project/Services/ProjectAvatarStore.ts";
import * as ThreadBackgroundLiveness from "../ThreadBackgroundLiveness.ts";
import { OrchestrationProjectionPipeline } from "../Services/ProjectionPipeline.ts";
import { ProjectionSnapshotQuery } from "../Services/ProjectionSnapshotQuery.ts";
import { OrchestrationProjectionPipelineLive } from "./ProjectionPipeline.ts";
import { OrchestrationProjectionSnapshotQueryLive } from "./ProjectionSnapshotQuery.ts";

const MockProjectAvatarStoreLive = Layer.succeed(ProjectAvatarStore, {
  write: () => Effect.die("ProjectAvatarStore.write not implemented in test"),
  read: () => Effect.succeed(null),
  remove: () => Effect.void,
});

const layer = OrchestrationProjectionSnapshotQueryLive.pipe(
  Layer.provide(ThreadBackgroundLiveness.layer),
  Layer.provide(RepositoryIdentityResolverLive),
  Layer.provideMerge(
    OrchestrationProjectionPipelineLive.pipe(
      Layer.provideMerge(OrchestrationEventStoreLive),
      Layer.provideMerge(
        ServerConfig.layerTest(process.cwd(), { prefix: "ryco-project-organization-" }),
      ),
      Layer.provideMerge(SqlitePersistenceMemory),
      Layer.provideMerge(MockProjectAvatarStoreLive),
      Layer.provideMerge(NodeServices.layer),
    ),
  ),
);

const now = "2026-10-08T10:00:00.000Z";
const pinnedAt = "2026-10-08T11:00:00.000Z";
const archivedAt = "2026-10-08T12:00:00.000Z";
const projectId = ProjectId.make("project-organized");

const eventBase = (id: string, occurredAt: string) => ({
  eventId: EventId.make(id),
  aggregateKind: "project" as const,
  aggregateId: projectId,
  occurredAt,
  commandId: CommandId.make(id),
  causationEventId: null,
  correlationId: CommandId.make(id),
  metadata: {},
});

it.layer(Layer.fresh(layer))("OrchestrationProjectionPipeline project organization", (it) => {
  it.effect("persists pin and archive times and reads them back everywhere", () =>
    Effect.gen(function* () {
      const eventStore = yield* OrchestrationEventStore;
      const pipeline = yield* OrchestrationProjectionPipeline;
      const snapshots = yield* ProjectionSnapshotQuery;
      const readShell = () =>
        snapshots.getProjectShellById(projectId).pipe(Effect.map(Option.getOrNull));

      yield* eventStore.append({
        ...eventBase("evt-create", now),
        type: "project.created",
        payload: {
          projectId,
          title: "Organized",
          workspaceRoot: "/tmp/organized",
          defaultModelSelection: null,
          scripts: [],
          createdAt: now,
          updatedAt: now,
        },
      });
      yield* pipeline.bootstrap;
      // Unset times stay off the shell, so other projects' shells do not grow.
      const fresh = yield* readShell();
      assert.isNotNull(fresh);
      assert.isFalse("pinnedAt" in fresh!);
      assert.isFalse("archivedAt" in fresh!);

      yield* eventStore.append({
        ...eventBase("evt-pin", pinnedAt),
        type: "project.meta-updated",
        payload: { projectId, pinnedAt, updatedAt: pinnedAt },
      });
      yield* eventStore.append({
        ...eventBase("evt-archive", archivedAt),
        type: "project.meta-updated",
        payload: { projectId, archivedAt, updatedAt: archivedAt },
      });
      // A rename keeps both.
      yield* eventStore.append({
        ...eventBase("evt-rename", archivedAt),
        type: "project.meta-updated",
        payload: { projectId, title: "Renamed", updatedAt: archivedAt },
      });
      yield* pipeline.bootstrap;

      const shell = yield* readShell();
      assert.strictEqual(shell?.pinnedAt, pinnedAt);
      assert.strictEqual(shell?.archivedAt, archivedAt);
      assert.strictEqual(shell?.title, "Renamed");
      const shellSnapshotProject = (yield* snapshots.getShellSnapshot()).projects.find(
        (project) => project.id === projectId,
      );
      assert.strictEqual(shellSnapshotProject?.archivedAt, archivedAt);
      const commandProject = (yield* snapshots.getCommandReadModel()).projects.find(
        (project) => project.id === projectId,
      );
      assert.strictEqual(commandProject?.pinnedAt, pinnedAt);
      assert.strictEqual(commandProject?.archivedAt, archivedAt);

      yield* eventStore.append({
        ...eventBase("evt-clear", archivedAt),
        type: "project.meta-updated",
        payload: { projectId, pinnedAt: null, archivedAt: null, updatedAt: archivedAt },
      });
      yield* pipeline.bootstrap;
      const cleared = yield* readShell();
      assert.isNotNull(cleared);
      assert.isFalse("pinnedAt" in cleared!);
      assert.isFalse("archivedAt" in cleared!);
    }),
  );
});
