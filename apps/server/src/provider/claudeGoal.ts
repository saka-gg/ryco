/**
 * Claude Code's native goals (`/goal <condition>`), read from the SDK stream.
 *
 * Claude has no goal API outside a turn. Its goal is set, shown and cleared by the `/goal`
 * slash command, and only the transcript tells what happened:
 * - `/goal X` replies `Goal set: X` (a synthetic assistant message) and works toward X in the
 *   same CLI turn. Each time Claude tries to stop, a separate check decides whether X holds; when
 *   it does not, Claude continues and the check's reason arrives as a synthetic user message
 *   `Stop hook feedback:\n[X]: reason`. A check that passes clears the goal without any message.
 * - After too many unmet checks in one turn the CLI ends the turn anyway (notification
 *   `stop-hook-block-cap`); the goal stays set.
 * - `/goal` replies `Goal active: X (N turns)\nLast check: …` or `No goal set…`, and `/goal clear`
 *   replies `Goal cleared: X` or `No goal set`. Both are local commands: no model request.
 * - A context-limit, auth or billing failure drops the goal, reported only as an informational
 *   line `Goal cleared after an unrecoverable error (…`.
 *
 * Ryco owns the goal's state (paused, blocked, complete have no Claude equivalent): the adapter
 * aligns Claude's goal with it before each prompt and reports what Claude's checks decided.
 *
 * @module claudeGoal
 */
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { THREAD_GOAL_LAST_CHECK_MAX_CHARS, type ThreadGoal } from "@ryco/contracts";

/** The slash command; also the name the CLI lists it under. */
export const CLAUDE_GOAL_COMMAND = "goal";
export const CLAUDE_GOAL_STATUS_PROMPT = "/goal";
export const CLAUDE_GOAL_CLEAR_PROMPT = "/goal clear";
export const claudeGoalSetPrompt = (objective: string): string => `/goal ${objective}`;

/** The command names of an `initialize` response, or undefined when it lists none. */
export function readClaudeCommandNames(result: unknown): ReadonlyArray<string> | undefined {
  if (result === null || typeof result !== "object") return undefined;
  const commands = Reflect.get(result, "commands");
  if (!Array.isArray(commands)) return undefined;
  return commands.flatMap((command: unknown) => {
    const name =
      command !== null && typeof command === "object" ? Reflect.get(command, "name") : undefined;
    return typeof name === "string" ? [name] : [];
  });
}

/** Claude's goal as its transcript last showed it. */
export interface ClaudeNativeGoal {
  readonly objective: string;
  /** Unmet checks so far. */
  readonly checks: number;
  readonly lastCheck?: string;
}

/** What one SDK frame says about Claude's goal. */
export type ClaudeGoalFrame =
  /** A `/goal` command's own reply (synthetic): never transcript content. */
  | {
      readonly kind: "reply";
      readonly text: string;
      readonly goal: ClaudeNativeGoal | null | undefined;
    }
  /** A check found the goal unmet and Claude continues. */
  | { readonly kind: "check"; readonly objective: string; readonly reason: string }
  /** The CLI dropped the goal after a failure it cannot recover from. */
  | { readonly kind: "dropped"; readonly detail: string }
  /** The CLI ended the turn although the goal's check kept blocking it. */
  | { readonly kind: "check-cap" };

const GOAL_SET_PREFIX = "Goal set: ";
const GOAL_ACTIVE =
  /^Goal active: ([\s\S]+?) \((?:not yet evaluated|(\d+) turns?)\)(?:\nLast check: ([\s\S]*))?$/u;
const GOAL_DROPPED_PREFIX = "Goal cleared after an unrecoverable error (";
const STOP_HOOK_FEEDBACK_PREFIX = "Stop hook feedback:\n";
const CHECK_CAP_NOTIFICATION_KEY = "stop-hook-block-cap";

function textOf(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const parts: Array<string> = [];
  for (const block of content) {
    if (
      block !== null &&
      typeof block === "object" &&
      Reflect.get(block, "type") === "text" &&
      typeof Reflect.get(block, "text") === "string"
    ) {
      parts.push(Reflect.get(block, "text") as string);
    }
  }
  return parts.length > 0 ? parts.join("") : undefined;
}

const isRoot = (message: SDKMessage): boolean => {
  const parent = Reflect.get(message, "parent_tool_use_id");
  return parent === null || parent === undefined;
};

const boundedCheck = (reason: string): string => {
  const trimmed = reason.trim();
  return trimmed.length <= THREAD_GOAL_LAST_CHECK_MAX_CHARS
    ? trimmed
    : `${trimmed.slice(0, THREAD_GOAL_LAST_CHECK_MAX_CHARS - 1)}…`;
};

/**
 * What a `/goal` reply says Claude's goal is: the goal, null for none, or undefined when the
 * reply does not tell (a usage line, a refusal such as the condition's length limit).
 */
export function parseClaudeGoalReply(text: string): ClaudeNativeGoal | null | undefined {
  const reply = text.trim();
  if (reply.startsWith(GOAL_SET_PREFIX)) {
    const objective = reply.slice(GOAL_SET_PREFIX.length).trim();
    return objective.length > 0 ? { objective, checks: 0 } : undefined;
  }
  if (reply.startsWith("Goal cleared") || reply.startsWith("No goal set")) return null;
  const active = GOAL_ACTIVE.exec(reply);
  if (active?.[1] === undefined) return undefined;
  const lastCheck = active[3]?.trim();
  return {
    objective: active[1],
    checks: Number(active[2] ?? 0),
    ...(lastCheck ? { lastCheck: boundedCheck(lastCheck) } : {}),
  };
}

/** A synthetic assistant reply of the `/goal` command, or undefined for any other frame. */
function goalCommandReply(message: SDKMessage): string | undefined {
  if (message.type !== "assistant" || !isRoot(message)) return undefined;
  const run = Reflect.get(message, "local_command_run");
  const fromGoalCommand =
    run !== null && typeof run === "object" && Reflect.get(run, "command") === CLAUDE_GOAL_COMMAND;
  const text = textOf(message.message.content);
  if (text === undefined) return undefined;
  if (fromGoalCommand) return text;
  // CLIs that do not name the command: a synthetic reply in the command's own words.
  if (message.message.model !== "<synthetic>") return undefined;
  return parseClaudeGoalReply(text) !== undefined ? text : undefined;
}

export function readClaudeGoalFrame(message: SDKMessage): ClaudeGoalFrame | undefined {
  const reply = goalCommandReply(message);
  if (reply !== undefined) {
    return { kind: "reply", text: reply, goal: parseClaudeGoalReply(reply) };
  }
  if (message.type === "user") {
    if (!isRoot(message) || Reflect.get(message, "isSynthetic") !== true) return undefined;
    const text = textOf(message.message.content);
    if (text === undefined || !text.startsWith(STOP_HOOK_FEEDBACK_PREFIX)) return undefined;
    const feedback = text.slice(STOP_HOOK_FEEDBACK_PREFIX.length);
    // `[objective]: reason`; the objective may itself contain `]: `, so the first match after
    // the opening bracket is not enough on its own. The caller compares it with the goal.
    if (!feedback.startsWith("[")) return undefined;
    const separator = feedback.lastIndexOf("]: ");
    if (separator <= 1) return undefined;
    return {
      kind: "check",
      objective: feedback.slice(1, separator),
      reason: boundedCheck(feedback.slice(separator + 3)),
    };
  }
  if (message.type === "system") {
    if (message.subtype === "informational") {
      const content = Reflect.get(message, "content");
      if (typeof content === "string" && content.startsWith(GOAL_DROPPED_PREFIX)) {
        return { kind: "dropped", detail: content };
      }
      return undefined;
    }
    if (message.subtype === "notification") {
      return Reflect.get(message, "key") === CHECK_CAP_NOTIFICATION_KEY
        ? { kind: "check-cap" }
        : undefined;
    }
  }
  return undefined;
}

/**
 * A check's feedback for the goal `objective`. The feedback names the goal it checked; with an
 * objective that contains `]: ` the separator search above can split inside it, so a feedback
 * whose text starts with the whole objective counts too.
 */
export function claudeCheckMatchesGoal(
  frame: Extract<ClaudeGoalFrame, { kind: "check" }>,
  objective: string,
): { readonly reason: string } | undefined {
  if (frame.objective === objective) return { reason: frame.reason };
  const whole = `${frame.objective}]: ${frame.reason}`;
  const prefix = `${objective}]: `;
  return whole.startsWith(prefix)
    ? { reason: boundedCheck(whole.slice(prefix.length)) }
    : undefined;
}

/** What to send before a prompt so Claude's goal matches the one Ryco wants. */
export type ClaudeGoalAlignment =
  | { readonly kind: "none" }
  /** Claude has a goal Ryco does not pursue: clear it first (a local command). */
  | { readonly kind: "clear" }
  /** Ryco's goal turn: its prompt becomes `/goal X`, which sets the goal and pursues it. */
  | { readonly kind: "set-as-prompt"; readonly objective: string }
  /** A person's message while the goal is not set yet: `/goal X` follows it in the same turn. */
  | { readonly kind: "set-after-prompt"; readonly objective: string };

export function planClaudeGoalAlignment(input: {
  /** Ryco's goal; undefined when Ryco never told this session. */
  readonly desired: ThreadGoal | null | undefined;
  /** Claude's goal; undefined when unknown (the caller asks first). */
  readonly native: ClaudeNativeGoal | null;
  readonly goalTurn: boolean;
}): ClaudeGoalAlignment {
  const { desired, native } = input;
  if (desired === undefined) return { kind: "none" };
  if (desired === null || desired.status !== "active") {
    return native === null ? { kind: "none" } : { kind: "clear" };
  }
  if (native?.objective === desired.objective) return { kind: "none" };
  return input.goalTurn
    ? { kind: "set-as-prompt", objective: desired.objective }
    : { kind: "set-after-prompt", objective: desired.objective };
}

/** Ryco's goal carrying Claude's check progress, without delivery state. */
export function withClaudeGoalProgress(
  goal: ThreadGoal,
  native: ClaudeNativeGoal | null | undefined,
): ThreadGoal {
  const {
    synchronization: _synchronization,
    checks: _checks,
    lastCheck: _lastCheck,
    ...rest
  } = goal;
  if (native !== null && native !== undefined && native.objective === goal.objective) {
    return {
      ...rest,
      checks: native.checks,
      ...(native.lastCheck !== undefined ? { lastCheck: native.lastCheck } : {}),
    };
  }
  // A goal Claude does not hold (yet): keep what Ryco last saw of its checks.
  return {
    ...rest,
    checks: goal.checks ?? 0,
    ...(goal.lastCheck !== undefined ? { lastCheck: goal.lastCheck } : {}),
  };
}
