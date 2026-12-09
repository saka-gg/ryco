import type * as EffectAcpSchema from "effect-acp/schema";
import { describe, expect, it } from "vite-plus/test";

import { answerCodexElicitation } from "../codexMcpElicitation.ts";
import { planAcpElicitation, toAcpElicitationResponse } from "./AcpElicitation.ts";

const form = (
  requestedSchema: Extract<EffectAcpSchema.ElicitationRequest, { mode: "form" }>["requestedSchema"],
): EffectAcpSchema.ElicitationRequest => ({
  sessionId: "s1",
  mode: "form",
  message: "Which database should the service use?",
  requestedSchema,
});

describe("planAcpElicitation", () => {
  it("turns a form into one question per field, headed by the agent", () => {
    const plan = planAcpElicitation(
      form({
        type: "object",
        properties: {
          database: {
            type: "string",
            title: "Database",
            oneOf: [
              { const: "postgres", title: "PostgreSQL" },
              { const: "sqlite", title: "SQLite" },
            ],
          },
          notes: { type: "string", title: "Notes" },
        },
        required: ["database"],
      }),
      "Devin",
    );
    expect(plan.kind).toBe("form");
    if (plan.kind !== "form") return;
    expect(plan.questions.map((question) => question.header)).toEqual(["Devin", "Devin"]);
    expect(plan.questions[0]!.question).toContain("Which database should the service use?");
    expect(plan.questions[0]!.options.map((option) => option.label)).toEqual([
      "PostgreSQL",
      "SQLite",
      "Decline",
    ]);
    expect(plan.questions[1]!.options.map((option) => option.label)).toEqual(["Skip", "Decline"]);

    const answer = answerCodexElicitation(plan, {
      [plan.questions[0]!.id]: "SQLite",
      [plan.questions[1]!.id]: "Skip",
    });
    expect(answer.ok && toAcpElicitationResponse(answer.response)).toEqual({
      action: { action: "accept", content: { database: "sqlite" } },
    });
  });

  it("declines when the person declines, and reports invalid answers", () => {
    const plan = planAcpElicitation(
      form({
        type: "object",
        properties: { count: { type: "integer", title: "Count", minimum: 1 } },
        required: ["count"],
      }),
      "Devin",
    );
    if (plan.kind !== "form") throw new Error("expected a form");
    const id = plan.questions[0]!.id;
    const declined = answerCodexElicitation(plan, { [id]: "Decline" });
    expect(declined.ok && toAcpElicitationResponse(declined.response)).toEqual({
      action: { action: "decline" },
    });
    expect(answerCodexElicitation(plan, { [id]: "0" })).toMatchObject({
      ok: false,
      questionId: id,
    });
    const accepted = answerCodexElicitation(plan, { [id]: "3" });
    expect(accepted.ok && toAcpElicitationResponse(accepted.response)).toEqual({
      action: { action: "accept", content: { count: 3 } },
    });
  });

  it("does not offer URL elicitation", () => {
    expect(
      planAcpElicitation(
        {
          sessionId: "s1",
          mode: "url",
          elicitationId: "e1",
          url: "https://example.com/login",
          message: "Open this",
        },
        "Devin",
      ).kind,
    ).toBe("unsupported");
  });
});
