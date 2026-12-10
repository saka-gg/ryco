/**
 * ACP form elicitation (`session/elicitation`, mode `form`) → one Ryco pending question, and the
 * answer → the elicitation response. ACP forms use the same restricted JSON-Schema subset as MCP
 * elicitation, so the planning, validation and answer encoding are Codex's MCP elicitation module
 * (`codexMcpElicitation.ts`); this module only adapts the ACP request and response shapes.
 *
 * A client that registers this must advertise `clientCapabilities.elicitation.form`. URL mode is
 * never advertised, so a URL request is cancelled.
 *
 * @module AcpElicitation
 */
import type { UserInputQuestion } from "@ryco/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as EffectAcpSchema from "effect-acp/schema";
import * as EffectCodexSchema from "effect-codex-app-server/schema";

import {
  answerCodexElicitation,
  type CodexElicitationPlan,
  type CodexElicitationResponse,
  planCodexElicitation,
} from "../codexMcpElicitation.ts";
import type { AcpAdapterExtensionContext } from "../Layers/AcpAdapter.ts";

const ACP_ELICITATION_METHOD = "session/elicitation";
/** Answers that fail validation are asked again with the reason, at most this often in total. */
const MAX_ELICITATION_ATTEMPTS = 3;

const decodeFormSchema = Schema.decodeUnknownOption(
  EffectCodexSchema.McpServerElicitationRequestParams__McpElicitationSchema,
);

export const ACP_ELICITATION_CANCEL: EffectAcpSchema.ElicitationResponse = {
  action: { action: "cancel" },
};
const ACP_ELICITATION_DECLINE: EffectAcpSchema.ElicitationResponse = {
  action: { action: "decline" },
};

/** The question plan for an ACP elicitation; `agentName` heads the question card. */
export function planAcpElicitation(
  request: EffectAcpSchema.ElicitationRequest,
  agentName: string,
): CodexElicitationPlan {
  if (request.mode !== "form") {
    return { kind: "unsupported", reason: "URL elicitation is not offered to ACP agents" };
  }
  const schema = decodeFormSchema(request.requestedSchema);
  if (Option.isNone(schema)) {
    return { kind: "unsupported", reason: "form schema is not a supported object schema" };
  }
  return planCodexElicitation({
    mode: "form",
    message: request.message,
    requestedSchema: schema.value,
    serverName: agentName,
    threadId: request.sessionId,
    ...(request._meta ? { _meta: request._meta } : {}),
  });
}

/** The ACP response for an MCP-shaped elicitation response. */
export function toAcpElicitationResponse(
  response: CodexElicitationResponse,
): EffectAcpSchema.ElicitationResponse {
  switch (response.action) {
    case "accept": {
      const content = response.content as
        | EffectAcpSchema.ElicitationAcceptAction["content"]
        | undefined;
      return { action: content ? { action: "accept", content } : { action: "accept" } };
    }
    case "decline":
      return ACP_ELICITATION_DECLINE;
    default:
      return ACP_ELICITATION_CANCEL;
  }
}

function withRetryReason(
  questions: ReadonlyArray<UserInputQuestion>,
  questionId: string,
  reason: string,
): ReadonlyArray<UserInputQuestion> {
  return questions.map((question) =>
    question.id === questionId
      ? { ...question, question: `${question.question} (Previous answer: ${reason}.)` }
      : question,
  );
}

/**
 * Answers the agent's form elicitations by asking the person. A form Ryco cannot show, an
 * interrupted question, or a URL request is cancelled; repeated invalid answers decline.
 */
export const registerAcpFormElicitation = (
  context: AcpAdapterExtensionContext,
  agentName: string,
): Effect.Effect<void> =>
  context.runtime.handleElicitation((request) =>
    Effect.gen(function* () {
      yield* context.logNative(ACP_ELICITATION_METHOD, request);
      const plan = planAcpElicitation(request, agentName);
      if (plan.kind === "unsupported" || plan.kind === "url") {
        yield* Effect.logWarning("acp.elicitation.unsupported", {
          agent: agentName,
          mode: request.mode,
          reason: plan.kind === "unsupported" ? plan.reason : "url",
        });
        return ACP_ELICITATION_CANCEL;
      }
      let questions = plan.questions;
      for (let attempt = 1; attempt <= MAX_ELICITATION_ATTEMPTS; attempt += 1) {
        const resolved = yield* context.requestUserInput({
          questions,
          raw: { source: "acp.jsonrpc", method: ACP_ELICITATION_METHOD, payload: request },
          rawOnResolved: false,
        });
        if (resolved._tag === "cancelled") return ACP_ELICITATION_CANCEL;
        const answer = answerCodexElicitation(plan, resolved.answers);
        if (answer.ok) return toAcpElicitationResponse(answer.response);
        questions = withRetryReason(plan.questions, answer.questionId, answer.reason);
      }
      return ACP_ELICITATION_DECLINE;
    }),
  );
