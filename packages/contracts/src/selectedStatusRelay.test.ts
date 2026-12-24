import { describe, expect, it } from "vitest";

import {
  parseSelectedStatusNodeFrame,
  SELECTED_STATUS_RELAY_FEATURE,
  SELECTED_STATUS_RELAY_TYPE,
} from "./selectedStatusRelay.ts";

const grantId = "bd675e0c-24db-43b4-9f2b-e72ccb157830";
const observation = { state: "running", observedAt: 1_798_000_000, revision: 1 };
const publication = { type: "status", grantId, observation };
const frame = { type: SELECTED_STATUS_RELAY_TYPE, publication };
const enabled = {
  sender: "node",
  advertisedByNode: [SELECTED_STATUS_RELAY_FEATURE],
  acknowledgedByHub: [SELECTED_STATUS_RELAY_FEATURE],
} as const;

describe("staged selected-status control contract", () => {
  it("accepts only negotiated node-to-Hub status and withdrawal", () => {
    expect(parseSelectedStatusNodeFrame(frame, enabled)).toEqual(frame);
    const withdraw = { type: frame.type, publication: { type: "withdraw", grantId } };
    expect(parseSelectedStatusNodeFrame(withdraw, enabled)).toEqual(withdraw);
    expect(parseSelectedStatusNodeFrame(frame, { ...enabled, sender: "hub" })).toBeNull();
    expect(parseSelectedStatusNodeFrame(frame, { ...enabled, sender: "client" })).toBeNull();
    expect(parseSelectedStatusNodeFrame(frame, { ...enabled, advertisedByNode: [] })).toBeNull();
    expect(parseSelectedStatusNodeFrame(frame, { ...enabled, acknowledgedByHub: [] })).toBeNull();
    expect(parseSelectedStatusNodeFrame({ ...frame, type: "data" }, enabled)).toBeNull();
  });

  it("rejects extra metadata instead of silently stripping it", () => {
    expect(parseSelectedStatusNodeFrame({ ...frame, nodeId: "claimed" }, enabled)).toBeNull();
    for (const extra of [{ threadId: "local" }, { projectId: "local" }, { prompt: "secret" }]) {
      expect(
        parseSelectedStatusNodeFrame(
          { ...frame, publication: { ...publication, ...extra } },
          enabled,
        ),
      ).toBeNull();
    }
    expect(
      parseSelectedStatusNodeFrame(
        {
          ...frame,
          publication: { ...publication, observation: { ...observation, text: "secret" } },
        },
        enabled,
      ),
    ).toBeNull();
    expect(
      parseSelectedStatusNodeFrame(
        { ...frame, publication: { type: "withdraw", grantId, observation } },
        enabled,
      ),
    ).toBeNull();
  });

  it("validates the opaque id, fixed enum and bounded integer values", () => {
    expect(
      parseSelectedStatusNodeFrame(
        { ...frame, publication: { ...publication, grantId: "thread-id" } },
        enabled,
      ),
    ).toBeNull();
    for (const invalid of [
      { state: "free text" },
      { observedAt: -1 },
      { observedAt: 1_798_000_000_000 },
      { observedAt: Infinity },
      { revision: 0 },
      { revision: 1.5 },
      { revision: Number.MAX_SAFE_INTEGER + 1 },
    ]) {
      expect(
        parseSelectedStatusNodeFrame(
          {
            ...frame,
            publication: { ...publication, observation: { ...observation, ...invalid } },
          },
          enabled,
        ),
      ).toBeNull();
    }
  });
});
