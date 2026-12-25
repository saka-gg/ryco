import {
  EnvironmentId,
  type ModelSelection,
  type OrchestrationCommand,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type ThreadTitleRegenerationError,
  type ThreadWorkGroup,
} from "@ryco/contracts";
import { Deferred, Effect, Fiber, Option } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { OrchestrationCommandInvariantError } from "../Errors.ts";
import { makeThreadTitleRegeneration } from "./ThreadTitleRegeneration.ts";

const threadId = ThreadId.make("thread-title-regeneration");
const projectId = ProjectId.make("project-title-regeneration");
const selection: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5-codex",
};

/** A thread titled `title` whose title commands apply like the decider's `expectedTitle`. */
function harness(input: {
  readonly messages: ReadonlyArray<string>;
  readonly ready?: boolean;
  readonly generate?: Effect.Effect<string>;
}) {
  const state = {
    title: "Fix login",
    generations: [] as unknown[],
    commands: [] as unknown[],
    parentThreadId: null as ThreadId | null,
    rootWorkGroup: undefined as ThreadWorkGroup | undefined,
  };
  const service = makeThreadTitleRegeneration({
    readThread: (id) =>
      Effect.sync(() =>
        Option.some({
          title: state.title,
          projectId,
          worktreePath: "/repo-feature",
          ...(id === threadId && state.parentThreadId !== null
            ? {
                lineage: {
                  parentThreadId: state.parentThreadId,
                  rootThreadId: state.parentThreadId,
                  relationship: "delegated",
                },
              }
            : state.rootWorkGroup === undefined
              ? {}
              : { workGroup: state.rootWorkGroup }),
        }),
      ),
    readProject: (id) => Effect.succeed(Option.some({ id, workspaceRoot: "/repo" })),
    readUserMessages: () => Effect.succeed(input.messages),
    getSettings: Effect.succeed({
      textGenerationModelSelection: selection,
      threadTitleMaxWords: 4,
    }),
    readySelection: (value) => Effect.succeed(input.ready === false ? null : value),
    generateThreadTitle: (request) =>
      Effect.sync(() => state.generations.push(request)).pipe(
        Effect.andThen(input.generate ?? Effect.succeed("Login redirect and session restore")),
        Effect.map((title) => ({ title })),
      ),
    engine: {
      dispatch: (command: OrchestrationCommand) =>
        Effect.suspend(() => {
          state.commands.push(command);
          if (command.type !== "thread.meta.update" || command.title === undefined) {
            return Effect.succeed({ sequence: state.commands.length });
          }
          if (command.expectedTitle !== undefined && command.expectedTitle !== state.title) {
            return Effect.fail(
              new OrchestrationCommandInvariantError({
                commandType: command.type,
                detail: "renamed",
                failedPrecondition: "expectedTitle",
              }),
            );
          }
          state.title = command.title;
          return Effect.succeed({ sequence: state.commands.length });
        }),
    },
  });
  return { state, service };
}

const failureOf = <A>(effect: Effect.Effect<A, ThreadTitleRegenerationError>) =>
  Effect.runPromise(
    effect.pipe(
      Effect.flip,
      Effect.map((error) => error.reason),
    ),
  );

describe("ThreadTitleRegeneration work groups", () => {
  const others = [{ title: "Backend", text: "Move the session endpoint" }];

  it("names the group on the thread it starts from", async () => {
    const { state, service } = harness({ messages: ["Fix login"] });
    state.parentThreadId = ThreadId.make("thread-group-root");
    await Effect.runPromise(service.nameWorkGroup({ threadId, others }));
    expect(state.generations).toEqual([
      expect.objectContaining({
        context: "group",
        message: expect.stringContaining("Move the session endpoint"),
      }),
    ]);
    expect(state.commands).toEqual([
      expect.objectContaining({
        type: "thread.work-group.record",
        threadId: "thread-group-root",
        title: "Login redirect and session restore",
      }),
    ]);
  });

  it("leaves a group alone that is named, or that starts on another node", async () => {
    for (const workGroup of [
      { title: "Generated" },
      { customTitle: "By hand" },
      {
        startedBy: {
          environmentId: EnvironmentId.make("other"),
          threadId: ThreadId.make("starter"),
          nodeLabel: "Mac mini",
        },
      },
    ]) {
      const { state, service } = harness({ messages: ["Fix login"] });
      state.rootWorkGroup = workGroup;
      await Effect.runPromise(service.nameWorkGroup({ threadId, others }));
      expect(state.generations).toEqual([]);
      expect(state.commands).toEqual([]);
    }
  });
});

describe("ThreadTitleRegeneration", () => {
  it("names the thread from its first and latest messages with the word limit", async () => {
    const { state, service } = harness({ messages: ["Fix login", "Also restore sessions"] });
    const result = await Effect.runPromise(service.regenerate(threadId));
    expect(result).toEqual({ title: "Login redirect and session restore", applied: true });
    expect(state.title).toBe("Login redirect and session restore");
    expect(state.generations).toEqual([
      expect.objectContaining({
        cwd: "/repo-feature",
        context: "conversation",
        maxWords: 4,
        modelSelection: selection,
      }),
    ]);
    expect(state.commands).toEqual([
      expect.objectContaining({
        type: "thread.meta.update",
        title: "Login redirect and session restore",
        expectedTitle: "Fix login",
      }),
    ]);
  });

  it("keeps a rename made while the title was generated", async () => {
    const release = Effect.runSync(Deferred.make<void>());
    const { state, service } = harness({
      messages: ["Fix login"],
      generate: Deferred.await(release).pipe(Effect.as("Login redirect")),
    });
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(service.regenerate(threadId));
        yield* Effect.yieldNow;
        state.title = "Renamed by hand";
        yield* Deferred.succeed(release, undefined);
        return yield* Fiber.join(fiber);
      }),
    );
    expect(result).toEqual({ title: "Renamed by hand", applied: false });
    expect(state.title).toBe("Renamed by hand");
  });

  it("runs one regeneration per thread at a time", async () => {
    const release = Effect.runSync(Deferred.make<void>());
    const { state, service } = harness({
      messages: ["Fix login"],
      generate: Deferred.await(release).pipe(Effect.as("Login redirect")),
    });
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const first = yield* Effect.forkChild(service.regenerate(threadId));
        yield* Effect.yieldNow;
        const second = yield* service.regenerate(threadId).pipe(
          Effect.flip,
          Effect.map((error) => error.reason),
        );
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(first);
        // Free again once the first one ended.
        const third = yield* service.regenerate(threadId);
        return { second, third };
      }),
    );
    expect(outcome.second).toBe("busy");
    expect(outcome.third.applied).toBe(true);
    expect(state.generations).toHaveLength(2);
  });

  it("explains why it cannot name the thread", async () => {
    expect(await failureOf(harness({ messages: ["  "] }).service.regenerate(threadId))).toBe(
      "no-messages",
    );
    expect(
      await failureOf(
        harness({ messages: ["Fix login"], ready: false }).service.regenerate(threadId),
      ),
    ).toBe("provider-unavailable");
    expect(
      await failureOf(
        harness({ messages: ["Fix login"], generate: Effect.die("boom") }).service.regenerate(
          threadId,
        ),
      ),
    ).toBe("failed");
  });
});
