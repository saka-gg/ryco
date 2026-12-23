import * as Schema from "effect/Schema";
import {
  ProjectId,
  ThreadId,
  NonNegativeInt,
  PositiveInt,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { OrchestrationThreadHistoryCursor } from "./orchestration.ts";

/** A linked node (environment id or label) the read is served by; private sessions only. */
const node = Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)));

export const AgentControlReadProjectInput = Schema.Struct({ node, projectId: ProjectId });
export const AgentControlInspectThreadInput = Schema.Struct({
  node,
  threadId: ThreadId,
  section: Schema.Literals(["info", "agents", "activities", "plans", "review", "terminals"]),
  limit: Schema.optional(PositiveInt.check(Schema.isLessThanOrEqualTo(100))),
  cursor: Schema.optional(OrchestrationThreadHistoryCursor),
});
export const AgentControlWaitThreadsInput = Schema.Struct({
  node,
  threadIds: Schema.Array(ThreadId).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
  timeoutMs: Schema.optional(NonNegativeInt),
});

export const AgentControlSearchThreadsInput = Schema.Struct({
  node,
  query: TrimmedNonEmptyString.check(Schema.isMaxLength(1000)),
  projectId: Schema.optional(ProjectId),
  threadId: Schema.optional(ThreadId),
  limit: Schema.optional(PositiveInt.check(Schema.isLessThanOrEqualTo(100))),
});
export const AgentControlReadDiffInput = Schema.Struct({
  node,
  threadId: ThreadId,
  toTurnCount: NonNegativeInt,
  ignoreWhitespace: Schema.optionalKey(Schema.Boolean),
});
export const AgentControlReadThreadFileInput = Schema.Struct({
  node,
  threadId: ThreadId,
  relativePath: TrimmedNonEmptyString.check(Schema.isMaxLength(4096)),
});
