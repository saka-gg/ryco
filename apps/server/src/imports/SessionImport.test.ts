import { ProviderRegistry } from "../provider/Services/ProviderRegistry.ts";
import * as SqlClient from "effect/sql/SqlClient";
import { afterEach, expect, it } from "vitest";
import { Effect, Layer, Option } from "effect";
import { mkdtemp, mkdir, readdir, writeFile, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { NodeServices } from "@effect/platform-node";
import {
  ProjectId,
  ProviderInstanceId,
  ProviderDriverKind,
  type OrchestrationCommand,
  type OrchestrationProjectShell,
} from "@ryco/contracts";
import { makeSessionImport } from "./SessionImport.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import recoveryMigration from "../persistence/Migrations/067_SessionImportRecovery.ts";
import migration from "../persistence/Migrations/062_SessionImports.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  ProviderSessionDirectory,
  type ProviderRuntimeBinding,
} from "../provider/Services/ProviderSessionDirectory.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { WorkspaceAccessPolicy } from "../workspace/Services/WorkspaceAccessPolicy.ts";
import { sourceKey } from "./sourceHistory.ts";
import { id, codexFixture, piFileName, piFixture, piId } from "./sourceHistory.fixtures.ts";
import { piEncodedCwd } from "../provider/pi/piSessionStore.ts";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/**
 * The importer's services around one target project and one provider instance. Publication
 * fails while `state.fail` is set, like a process interrupted before it commits.
 */
function importEnvironment(input: {
  readonly driver: "codex" | "pi";
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  readonly state: { published: boolean; fail: boolean; writes: number };
  readonly commands: Map<string, OrchestrationCommand>;
  readonly bindings: ProviderRuntimeBinding[];
}) {
  const { state } = input;
  return Layer.mergeAll(
    NodeSqliteClient.layerMemory(),
    NodeServices.layer,
    Layer.succeed(ProviderRegistry, {
      getProviders: Effect.succeed([
        {
          instanceId: input.instanceId,
          driver: input.driver,
          installed: true,
          enabled: true,
          models: [{ slug: input.model }],
        },
      ]),
    } as unknown as ProviderRegistry["Service"]),
    Layer.succeed(ServerSettingsService, {
      withSettingsSnapshot: <A, E, R>(effect: Effect.Effect<A, E, R>) => effect,
      getSettings: Effect.succeed({
        providers: {},
        providerInstances: {
          [input.instanceId]: {
            driver: ProviderDriverKind.make(input.driver),
            enabled: true,
            config: {},
          },
        },
      }),
    } as unknown as ServerSettingsService["Service"]),
    Layer.succeed(ProviderSessionDirectory, {
      upsert: (binding: ProviderRuntimeBinding) =>
        Effect.sync(() => {
          state.writes++;
          input.bindings.push(binding);
        }),
    } as unknown as ProviderSessionDirectory["Service"]),
    Layer.succeed(OrchestrationEngineService, {
      dispatch: (
        command: OrchestrationCommand,
        admission?: Parameters<OrchestrationEngineService["Service"]["dispatch"]>[1],
      ) => {
        const commit = Effect.gen(function* () {
          if (state.fail) return yield* Effect.fail(new Error("synthetic process interruption"));
          input.commands.set(command.commandId, command);
          state.published = true;
          return { sequence: 1 };
        });
        const admitted = admission ? admission.admit(commit) : commit;
        return admission?.withCommitLease ? admission.withCommitLease(admitted) : admitted;
      },
    } as unknown as OrchestrationEngineService["Service"]),
    Layer.succeed(ProjectionSnapshotQuery, {
      getProjectShellById: () =>
        Effect.succeed(
          Option.some({
            id: input.projectId,
            workspaceRoot: input.workspaceRoot,
          } as OrchestrationProjectShell),
        ),
      getThreadShellById: () => Effect.succeed(state.published ? Option.some({}) : Option.none()),
    } as unknown as ProjectionSnapshotQuery["Service"]),
    Layer.succeed(WorkspaceAccessPolicy, {
      isRestricted: false,
      accessRoot: undefined,
      assertExistingPath: ({ path: value }) => Effect.succeed(value),
      assertPath: ({ path: value }) => Effect.succeed(value),
    }),
  );
}

it("restarts an interrupted import without reforking, deduplicates completed retries and never resumes the source", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "ryco-import-restart-")));
  roots.push(root);
  await mkdir(path.join(root, "sessions"));
  const file = path.join(root, "sessions", `rollout-${id}.jsonl`);
  await writeFile(file, codexFixture());
  const native = "22222222-2222-4222-8222-222222222222";
  const projectId = ProjectId.make("target");
  const instanceId = ProviderInstanceId.make("codex");
  const state = { published: false, fail: true, writes: 0 };
  let forks = 0;
  const commands = new Map<string, OrchestrationCommand>();
  const bindings: ProviderRuntimeBinding[] = [];
  const env = importEnvironment({
    driver: "codex",
    instanceId,
    model: "fixture-model",
    projectId,
    workspaceRoot: root,
    state,
    commands,
    bindings,
  });
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* migration;
      yield* recoveryMigration;
      const options = {
        rootForSource: () => root,
        fork: async ({ sourceId }: { sourceId: string }) => {
          forks++;
          const copiedId = sourceId === id ? native : "88888888-1111-4111-8111-111111111111";
          const contents = await readFile(
            path.join(root, "sessions", `rollout-${sourceId}.jsonl`),
            "utf8",
          );
          await writeFile(
            path.join(root, "sessions", `rollout-${copiedId}.jsonl`),
            contents
              .replaceAll(sourceId, copiedId)
              .replace('"payload":{', `"payload":{"forked_from_id":"${sourceId}",`),
          );
          return copiedId;
        },
        verifyNative: async () => {},
      };
      const sql = yield* SqlClient.SqlClient;
      const importer = yield* makeSessionImport(options);
      const page = yield* importer.discover({
        source: "codex",
        search: "fixture",
        offset: 0,
        includeArchived: false,
      });
      expect(page.items).toHaveLength(1);
      const request = {
        source: "codex" as const,
        key: page.items[0]!.key,
        projectId,
        modelSelection: { instanceId, model: "fixture-model" },
      };
      expect(
        (yield* Effect.exit(
          importer.importSession({
            ...request,
            modelSelection: { ...request.modelSelection, model: "unavailable-model" },
          }),
        ))._tag,
      ).toBe("Failure");
      expect(forks).toBe(0);
      expect((yield* Effect.exit(importer.importSession(request)))._tag).toBe("Failure");
      expect(forks).toBe(1);
      expect(
        (yield* Effect.exit(
          importer.importSession({ ...request, projectId: ProjectId.make("changed") }),
        ))._tag,
      ).toBe("Failure");
      expect(
        (yield* Effect.exit(
          importer.importSession({
            ...request,
            modelSelection: { instanceId: ProviderInstanceId.make("changed"), model: "fixture" },
          }),
        ))._tag,
      ).toBe("Failure");
      expect(forks).toBe(1);
      state.fail = false;
      // Reconstruct all process-local importer state while retaining its database.
      const restarted = yield* makeSessionImport(options);
      const result = yield* restarted.importSession(request);
      expect(result.alreadyImported).toBe(false);
      expect(forks).toBe(1);
      expect(commands.size).toBe(1);
      const binding = bindings.at(-1)!;
      expect(binding.resumeCursor).toEqual({ threadId: native });
      expect(binding.runtimeSessionId).not.toBe(id);
      const before = state.writes;
      expect((yield* restarted.importSession(request)).alreadyImported).toBe(true);
      expect(state.writes).toBe(before);
      const command = [...commands.values()][0]!;
      expect(command.type).toBe("thread.history.import");
      if (command.type === "thread.history.import") {
        expect(
          command.messages.every((message) => !message.streaming && message.turnId !== null),
        ).toBe(true);
        expect(command.messages.map((message) => message.text)).toEqual([
          "Please explain this fixture.",
          "A safe answer.",
        ]);
      }
      expect(
        (yield* restarted.discover({
          source: "codex",
          search: "",
          offset: 0,
          includeArchived: false,
        })).items[0]?.importedThreadId,
      ).toBe(result.threadId);
      // Crash after publication but before completion acknowledgement must never
      // replace a runtime cursor that may already contain new turns.
      yield* sql`UPDATE session_imports SET completed = 0 WHERE source_key = ${request.key}`;
      yield* restarted.importSession(request);
      expect(state.writes).toBe(before);
      expect(forks).toBe(1);
      // Recheck a retained copy after a crash between identity persistence and
      // source verification. A changed source stays paused; a stable one recovers.
      yield* sql`UPDATE session_imports SET completed = 0, phase = 'source-changed' WHERE source_key = ${request.key}`;
      yield* Effect.promise(() => writeFile(file, codexFixture() + "\n"));
      expect((yield* Effect.exit(restarted.importSession(request)))._tag).toBe("Failure");
      yield* Effect.promise(() => writeFile(file, codexFixture()));
      yield* restarted.importSession(request);
      expect(forks).toBe(1);
      // Crash during a native fork has no transactional acknowledgement. Refuse
      // another external fork and do not present an untracked copy as a source.
      yield* sql`UPDATE session_imports SET completed = 0, phase = 'forking' WHERE source_key = ${request.key}`;
      const uncertain = yield* makeSessionImport(options);
      expect((yield* Effect.exit(uncertain.importSession(request)))._tag).toBe("Failure");
      const unrelatedId = "66666666-1111-4111-8111-111111111111";
      const orphanId = "77777777-1111-4111-8111-111111111111";
      const unrelatedFile = path.join(root, "sessions", `rollout-${unrelatedId}.jsonl`);
      const orphanFile = path.join(root, "sessions", `rollout-${orphanId}.jsonl`);
      yield* Effect.promise(() =>
        writeFile(unrelatedFile, codexFixture().replaceAll(id, unrelatedId)),
      );
      yield* Effect.promise(() =>
        writeFile(
          orphanFile,
          codexFixture()
            .replaceAll(id, orphanId)
            .replace('"payload":{', `"payload":{"forked_from_id":"${id}",`),
        ),
      );
      const available = yield* uncertain.discover({
        source: "codex",
        search: "",
        offset: 0,
        includeArchived: true,
      });
      expect(available.items).toHaveLength(2);
      expect(available.items.find((item) => item.key === request.key)?.quarantined).toBe(true);
      const unrelated = available.items.find((item) => item.key !== request.key)!;
      expect(unrelated.quarantined).toBe(false);
      expect(
        (yield* Effect.exit(
          uncertain.importSession({ ...request, key: sourceKey("codex", root, orphanId) }),
        ))._tag,
      ).toBe("Failure");
      expect(forks).toBe(1);
      yield* uncertain.importSession({ ...request, key: unrelated.key });
      expect(forks).toBe(2);
      yield* Effect.promise(() => Promise.all([rm(unrelatedFile), rm(orphanFile)]));
      // Prepared intent means no native operation started, so retry is safe.
      yield* sql`UPDATE session_imports SET phase = 'prepared' WHERE source_key = ${request.key}`;
      yield* uncertain.importSession(request);
      expect(forks).toBe(3);
      // Aggregate budgets apply to uncached bytes, even when each file is legal.
      const padding = (
        JSON.stringify({ type: "fixture_non_display", data: "x".repeat(600_000) }) + "\n"
      ).repeat(20);
      for (let index = 3; index <= 5; index++) {
        const sourceId = `${index}`.repeat(8) + "-1111-4111-8111-111111111111";
        yield* Effect.promise(() =>
          writeFile(
            path.join(root, "sessions", `rollout-${sourceId}.jsonl`),
            codexFixture().replaceAll(id, sourceId) + "\n" + padding,
          ),
        );
      }
      const bounded = yield* makeSessionImport(options);
      const first = yield* bounded.discover({
        source: "codex",
        search: "",
        offset: 0,
        includeArchived: false,
      });
      expect(first.nextOffset).not.toBeNull();
      const second = yield* bounded.discover({
        source: "codex",
        search: "",
        offset: first.nextOffset!,
        includeArchived: false,
      });
      expect(first.items.length + second.items.length).toBe(4);
      const cached = yield* bounded.discover({
        source: "codex",
        search: "",
        offset: 0,
        includeArchived: false,
      });
      expect(cached.items).toHaveLength(4);
    }).pipe(Effect.provide(env)),
  );
  expect(await readFile(file, "utf8")).toBe(codexFixture());
});

const temporary = async (prefix: string) => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), prefix)));
  roots.push(dir);
  return dir;
};
const sessionFiles = async (dir: string) =>
  (await readdir(dir).catch(() => [] as string[])).filter((name) => name.endsWith(".jsonl"));

it("forks a Pi session into the target folder's session directory exactly once", async () => {
  const store = await temporary("ryco-import-pi-store-");
  const target = await temporary("ryco-import-pi-target-");
  const sourceDir = path.join(store, "--old-project--");
  await mkdir(sourceDir);
  const sourceFile = path.join(sourceDir, piFileName());
  await writeFile(sourceFile, piFixture());
  const targetDir = path.join(store, piEncodedCwd(target));
  const projectId = ProjectId.make("target");
  const instanceId = ProviderInstanceId.make("pi");
  const state = { published: false, fail: true, writes: 0 };
  const commands = new Map<string, OrchestrationCommand>();
  const bindings: ProviderRuntimeBinding[] = [];
  const env = importEnvironment({
    driver: "pi",
    instanceId,
    model: "m",
    projectId,
    workspaceRoot: target,
    state,
    commands,
    bindings,
  });
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* migration;
      yield* recoveryMigration;
      const sql = yield* SqlClient.SqlClient;
      // Only the store is redirected; the fork itself is the real Pi port.
      const options = { rootForSource: () => store };
      const importer = yield* makeSessionImport(options);
      const page = yield* importer.discover({
        source: "pi",
        search: "pi fixture",
        offset: 0,
        includeArchived: false,
      });
      expect(page.items.map((item) => [item.title, item.cwd, item.messageCount])).toEqual([
        ["Please explain this Pi fixture.", "/old/project", 2],
      ]);
      const request = {
        source: "pi" as const,
        key: page.items[0]!.key,
        projectId,
        modelSelection: { instanceId, model: "m" },
      };
      // Publication fails after the copy's identity is saved; the retry reuses that copy.
      expect((yield* Effect.exit(importer.importSession(request)))._tag).toBe("Failure");
      const copies = yield* Effect.promise(() => sessionFiles(targetDir));
      expect(copies).toHaveLength(1);
      const copyFile = path.join(targetDir, copies[0]!);
      state.fail = false;
      const restarted = yield* makeSessionImport(options);
      const result = yield* restarted.importSession(request);
      expect(result.alreadyImported).toBe(false);
      expect(yield* Effect.promise(() => sessionFiles(targetDir))).toEqual(copies);

      const [headerLine, ...entries] = (yield* Effect.promise(() => readFile(copyFile, "utf8")))
        .trimEnd()
        .split("\n");
      const header = JSON.parse(headerLine!);
      expect(header).toMatchObject({
        type: "session",
        version: 3,
        cwd: target,
        parentSession: sourceFile,
      });
      expect(header.id).not.toBe(piId);
      expect(copies[0]).toMatch(new RegExp(`^\\d{4}-\\d{2}-\\d{2}T[\\d-]+Z_${header.id}\\.jsonl$`));
      expect(entries).toEqual(piFixture().split("\n").slice(1));

      const binding = bindings.at(-1)!;
      expect(binding.provider).toBe("pi");
      expect(binding.resumeCursor).toEqual({
        schemaVersion: 1,
        sessionFile: copyFile,
        sessionId: header.id,
        turns: [[`import:${request.key}:turn:1`, "user0001"]],
      });
      const command = [...commands.values()][0]!;
      expect(command.type === "thread.history.import" && command.source).toBe("pi");
      if (command.type === "thread.history.import")
        expect(command.messages.map((message) => [message.turnId, message.text])).toEqual([
          [`import:${request.key}:turn:1`, "Please explain this Pi fixture."],
          [`import:${request.key}:turn:1`, "A safe Pi answer."],
        ]);

      // Completed retries never fork again, and the copy is not offered as a source.
      expect((yield* restarted.importSession(request)).alreadyImported).toBe(true);
      expect(yield* Effect.promise(() => sessionFiles(targetDir))).toEqual(copies);
      const again = yield* restarted.discover({
        source: "pi",
        search: "",
        offset: 0,
        includeArchived: false,
      });
      expect(again.items.map((item) => [item.key, item.importedThreadId])).toEqual([
        [request.key, result.threadId],
      ]);

      // An uncertain fork outcome is proved from Pi's own provenance and adopted, not reforked.
      yield* sql`UPDATE session_imports SET completed = 0, phase = 'forking', cursor_json = '{}', native_file = NULL, native_fingerprint = NULL WHERE source_key = ${request.key}`;
      const recovering = yield* makeSessionImport(options);
      expect((yield* Effect.exit(recovering.importSession(request)))._tag).toBe("Failure");
      const recovery = yield* recovering.reconcile({ source: "pi", key: request.key });
      expect(recovery.state).toBe("unique");
      expect(recovery.candidates).toEqual([{ id: header.id, messageCount: 2 }]);
      expect(recovery.adoptionToken).not.toBeNull();
      const adopted = yield* recovering.adopt({
        source: "pi",
        key: request.key,
        adoptionToken: recovery.adoptionToken!,
      });
      expect(adopted.threadId).toBe(result.threadId);
      const saved = yield* sql<{
        cursor_json: string;
      }>`SELECT cursor_json FROM session_imports WHERE source_key = ${request.key}`;
      expect(JSON.parse(saved[0]!.cursor_json)).toEqual(binding.resumeCursor);
      expect(yield* Effect.promise(() => sessionFiles(targetDir))).toEqual(copies);
    }).pipe(Effect.provide(env)),
  );
  expect(await readFile(sourceFile, "utf8")).toBe(piFixture());
});
