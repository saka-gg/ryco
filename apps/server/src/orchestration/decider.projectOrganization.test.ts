import {
  CommandId,
  EventId,
  ProjectId,
  type OrchestrationEvent,
  type OrchestrationReadModel,
} from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";
import { Effect } from "effect";

import { decideOrchestrationCommand } from "./decider.ts";
import { createEmptyReadModel, projectEvent } from "./projector.ts";

const PROJECT_ID = ProjectId.make("project-organization");
const CREATED_AT = "2026-01-01T00:00:00.000Z";

async function readModelWithProject(): Promise<OrchestrationReadModel> {
  return Effect.runPromise(
    projectEvent(createEmptyReadModel(CREATED_AT), {
      sequence: 1,
      eventId: EventId.make("evt-project-organization-create"),
      aggregateKind: "project",
      aggregateId: PROJECT_ID,
      type: "project.created",
      occurredAt: CREATED_AT,
      commandId: CommandId.make("cmd-project-organization-create"),
      causationEventId: null,
      correlationId: CommandId.make("cmd-project-organization-create"),
      metadata: {},
      payload: {
        projectId: PROJECT_ID,
        title: "Organized",
        workspaceRoot: "/tmp/organized",
        defaultModelSelection: null,
        scripts: [],
        createdAt: CREATED_AT,
        updatedAt: CREATED_AT,
      },
    }),
  );
}

async function update(
  readModel: OrchestrationReadModel,
  flags: { readonly pinned?: boolean; readonly archived?: boolean },
  sequence: number,
): Promise<{ readonly event: OrchestrationEvent; readonly readModel: OrchestrationReadModel }> {
  const result = await Effect.runPromise(
    decideOrchestrationCommand({
      command: {
        type: "project.meta.update",
        commandId: CommandId.make(`cmd-project-organization-${sequence}`),
        projectId: PROJECT_ID,
        ...flags,
      },
      readModel,
    }),
  );
  const decided = Array.isArray(result) ? result[0] : result;
  const event = { ...decided, sequence } as OrchestrationEvent;
  return { event, readModel: await Effect.runPromise(projectEvent(readModel, event)) };
}

function payloadOf(event: OrchestrationEvent) {
  expect(event.type).toBe("project.meta-updated");
  return event.payload as { pinnedAt?: string | null; archivedAt?: string | null };
}

const projectOf = (readModel: OrchestrationReadModel) =>
  readModel.projects.find((project) => project.id === PROJECT_ID);

describe("decider project organization", () => {
  it("stamps pinnedAt on pin and clears it on unpin", async () => {
    const pinned = await update(await readModelWithProject(), { pinned: true }, 2);
    const pinnedAt = payloadOf(pinned.event).pinnedAt;
    expect(typeof pinnedAt).toBe("string");
    expect(projectOf(pinned.readModel)?.pinnedAt).toBe(pinnedAt);

    const unpinned = await update(pinned.readModel, { pinned: false }, 3);
    expect(payloadOf(unpinned.event).pinnedAt).toBeNull();
    expect(projectOf(unpinned.readModel)?.pinnedAt).toBeNull();
  });

  it("keeps the first pin's time when pinned again", async () => {
    const pinned = await update(await readModelWithProject(), { pinned: true }, 2);
    const again = await update(pinned.readModel, { pinned: true }, 3);
    expect("pinnedAt" in payloadOf(again.event)).toBe(false);
    expect(projectOf(again.readModel)?.pinnedAt).toBe(projectOf(pinned.readModel)?.pinnedAt);
  });

  it("archives and unarchives without touching the pin", async () => {
    const pinned = await update(await readModelWithProject(), { pinned: true }, 2);
    const archived = await update(pinned.readModel, { archived: true }, 3);
    const archivedPayload = payloadOf(archived.event);
    expect(typeof archivedPayload.archivedAt).toBe("string");
    expect("pinnedAt" in archivedPayload).toBe(false);
    expect(projectOf(archived.readModel)?.archivedAt).toBe(archivedPayload.archivedAt);
    expect(projectOf(archived.readModel)?.pinnedAt).toBe(projectOf(pinned.readModel)?.pinnedAt);

    const unarchived = await update(archived.readModel, { archived: false }, 4);
    expect(payloadOf(unarchived.event).archivedAt).toBeNull();
    expect(projectOf(unarchived.readModel)?.archivedAt).toBeNull();
  });

  it("changes nothing for an unarchive of a project that is not archived", async () => {
    const readModel = await readModelWithProject();
    const result = await update(readModel, { archived: false, pinned: false }, 2);
    const payload = payloadOf(result.event);
    expect("archivedAt" in payload).toBe(false);
    expect("pinnedAt" in payload).toBe(false);
    // A no-op keeps updatedAt, so recency order and expectedUpdatedAt guards stay valid.
    expect(result.event.payload).toMatchObject({ updatedAt: CREATED_AT });
  });
});
