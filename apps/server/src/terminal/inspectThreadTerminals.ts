import { Effect } from "effect";
import type { TerminalManagerShape } from "./Services/Manager.ts";

/** Bounded, read-only snapshot shared by Agent Control and operator links. */
export const inspectThreadTerminals = (
  manager: Pick<TerminalManagerShape, "listSessions">,
  threadId: string,
) =>
  Effect.gen(function* () {
    const terminals = yield* manager.listSessions;
    return {
      terminals: terminals
        .filter((t) => t.threadId === threadId)
        .slice(0, 10)
        .map((t) => ({
          terminalId: t.terminalId,
          status: t.status,
          history: t.history.slice(-12_000),
          truncated: t.history.length > 12_000,
          exitCode: t.exitCode,
          updatedAt: t.updatedAt,
        })),
    };
  });
