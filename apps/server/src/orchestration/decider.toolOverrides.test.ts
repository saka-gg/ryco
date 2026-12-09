import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  EventId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  MessageId,
  type OrchestrationEvent,
} from "@ryco/contracts";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { decideOrchestrationCommand } from "./decider.ts";
import { createEmptyReadModel, projectEvent } from "./projector.ts";

const threadId = ThreadId.make("tools-thread");
const projectId = ProjectId.make("tools-project");
type WithoutSequence<T> = T extends unknown ? Omit<T, "sequence"> : never;
type PlannedEvent = WithoutSequence<OrchestrationEvent>;

function expectSingleEvent(value: unknown): PlannedEvent {
  if (Array.isArray(value)) {
    throw new Error(`Expected one event, received ${value.length}.`);
  }
  return value as PlannedEvent;
}

async function seedThread(at: string) {
  const projectEventValue = {
    sequence: 1,
    eventId: EventId.make("tools-project-created"),
    aggregateKind: "project" as const,
    aggregateId: projectId,
    type: "project.created" as const,
    occurredAt: at,
    commandId: CommandId.make("tools-project-create"),
    causationEventId: null,
    correlationId: null,
    metadata: {},
    payload: {
      projectId,
      title: "Tools project",
      workspaceRoot: "/tmp/tools-project",
      defaultModelSelection: null,
      scripts: [],
      createdAt: at,
      updatedAt: at,
    },
  } satisfies OrchestrationEvent;
  const withProject = await Effect.runPromise(
    projectEvent(createEmptyReadModel(at), projectEventValue),
  );
  return Effect.runPromise(
    projectEvent(withProject, {
      sequence: 2,
      eventId: EventId.make("tools-thread-created"),
      aggregateKind: "thread",
      aggregateId: threadId,
      type: "thread.created",
      occurredAt: at,
      commandId: CommandId.make("tools-thread-create"),
      causationEventId: null,
      correlationId: null,
      metadata: {},
      payload: {
        threadId,
        projectId,
        title: "Tools thread",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        branch: null,
        worktreePath: null,
        createdAt: at,
        updatedAt: at,
      },
    }),
  );
}

describe("thread tool switches", () => {
  it("records normalized switches on the thread", async () => {
    const at = "2026-12-09T10:00:00.000Z";
    const initial = await seedThread(at);
    const event = expectSingleEvent(
      await Effect.runPromise(
        decideOrchestrationCommand({
          readModel: initial,
          command: {
            type: "thread.tool-overrides.set",
            commandId: CommandId.make("tools-set"),
            threadId,
            toolOverrides: { mcpServers: { docs: false }, skills: {} },
            createdAt: at,
          },
        }),
      ),
    );
    expect(event.type).toBe("thread.tool-overrides-set");
    if (event.type !== "thread.tool-overrides-set") return;
    expect(event.payload.toolOverrides).toEqual({ mcpServers: { docs: false } });

    const projected = await Effect.runPromise(
      projectEvent(initial, { ...event, sequence: 3 } as OrchestrationEvent),
    );
    const thread = projected.threads.find((entry) => entry.id === threadId);
    expect(thread?.toolOverrides).toEqual({ mcpServers: { docs: false } });
  });

  it("refuses a change while a turn runs", async () => {
    const at = "2026-12-09T10:00:00.000Z";
    const initial = await seedThread(at);
    const running = {
      ...initial,
      threads: initial.threads.map((thread) =>
        thread.id === threadId
          ? ({ ...thread, latestTurn: { ...thread.latestTurn, state: "running" } } as typeof thread)
          : thread,
      ),
    };
    const exit = await Effect.runPromiseExit(
      decideOrchestrationCommand({
        readModel: running,
        command: {
          type: "thread.tool-overrides.set",
          commandId: CommandId.make("tools-set-running"),
          threadId,
          toolOverrides: { skills: { deploy: false } },
          createdAt: at,
        },
      }),
    );
    expect(exit._tag).toBe("Failure");
    expect(JSON.stringify(exit)).toContain("once its turn has finished");
  });
});
