import { EventId } from "@ryco/contracts/base-schemas";
import { describe, expect, it } from "vite-plus/test";

import { t } from "./model/homeChatFixture.ts";
import { requestTextOf } from "./requestText.ts";

type Conversation = Parameters<typeof requestTextOf>[0];
const conversation = (fields: Partial<Conversation> = {}): Conversation => ({
  activities: [],
  proposedPlans: [],
  latestTurn: null,
  ...fields,
});
const activity = (kind: string, payload: object): Conversation["activities"][number] => ({
  id: EventId.make(kind),
  kind,
  tone: "approval",
  summary: kind,
  turnId: null,
  sequence: 1,
  createdAt: "2026-01-14T10:00:00.000Z",
  payload: { requestId: "r1", ...payload },
});
const plan = (planMarkdown: string) =>
  conversation({
    proposedPlans: [
      {
        id: "p1",
        turnId: null,
        planMarkdown,
        implementedAt: null,
        implementationThreadId: null,
        createdAt: "2026-01-14T10:00:00.000Z",
        updatedAt: "2026-01-14T10:00:00.000Z",
      },
    ],
  });

describe("one line of what a chat asks", () => {
  it("is the command of an approval", () => {
    const asks = conversation({
      activities: [
        activity("approval.requested", { requestKind: "command", detail: "bun run\n  test" }),
      ],
    });
    expect(requestTextOf(asks, "approval", t)).toBe("bun run test");
  });

  it("is a question's own words", () => {
    const asks = conversation({
      activities: [
        activity("user-input.requested", {
          questions: [
            {
              id: "q1",
              header: "Database",
              question: "SQLite, or Postgres?",
              options: [
                { label: "SQLite", description: "In the repository" },
                { label: "Postgres", description: "The shared one" },
              ],
            },
          ],
        }),
      ],
    });
    expect(requestTextOf(asks, "question", t)).toBe("SQLite, or Postgres?");
  });

  it("is what a plan does, not its title", () => {
    expect(requestTextOf(plan("# Billing\n\n1. Copy **invoices**\n2. Switch"), "plan", t)).toBe(
      "Copy invoices",
    );
    expect(requestTextOf(plan("# Billing"), "plan", t)).toBe("Billing");
  });

  it("is nothing while the conversation is not there, or the chat asks nothing", () => {
    expect(requestTextOf(conversation(), "approval", t)).toBeNull();
    expect(requestTextOf(conversation(), "done", t)).toBeNull();
  });
});
