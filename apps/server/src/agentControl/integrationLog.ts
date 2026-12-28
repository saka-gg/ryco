/**
 * The server log's lines about integrations: connected apps (`docs/hub-apps.md`) and MCP clients
 * paired with this node. They say who asked for what, on which project or thread, and how it went,
 * so an owner can tell later what an assistant did here. They never hold what was in a request or
 * its answer: no message, prompt, title, search, path or credential.
 *
 * Not on the boot path: loaded with the first request, or by `integrationRecorder.ts`.
 *
 * @module agentControl/integrationLog
 */
import type { ProjectId, ThreadId } from "@ryco/contracts";
import { Effect, Option } from "effect";

import { logOnceEvery } from "../logOnceEvery.ts";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";

export interface IntegrationRequestLine {
  /** `app`: connected on the Hub. `mcp`: paired with this node. */
  readonly via: "app" | "mcp";
  readonly name: string;
  readonly integrationId?: string;
  readonly connectionId?: string;
  readonly requestId?: string;
  readonly operation: string;
  readonly outcome: string;
  readonly code?: string;
  readonly durationMs: number;
  readonly projectId?: string;
  readonly threadId?: string;
}

/** Mistakes in the asking, which an assistant makes and corrects by itself. */
const ORDINARY_CODES: ReadonlySet<string> = new Set([
  "ambiguous",
  "invalid",
  "not-found",
  "unsupported",
]);

/** One request, once it was answered. What was refused or failed stands out as a warning. */
export const integrationRequestLog = (line: IntegrationRequestLine): Effect.Effect<void> => {
  if (line.code === "rate-limited") {
    // An assistant in a loop must not push everything else out of the log.
    return logOnceEvery({
      key: `integration.rate-limited:${line.connectionId ?? line.integrationId}`,
      message: "integration.request",
      fields: { ...line },
    });
  }
  const ordinary = line.outcome === "ok" || ORDINARY_CODES.has(line.code ?? "");
  return (ordinary ? Effect.logInfo : Effect.logWarning)("integration.request", line);
};

type Projections = Pick<ProjectionSnapshotQueryShape, "getThreadShellById" | "getProjectShellById">;
const LOGGED_THREADS_MAX = 8;

/**
 * The threads and the project a request names by id. Only ones that exist here: an app can put
 * anything in those fields, and the log must not repeat it.
 */
export const loggedTargets = (
  projections: Projections,
  input: unknown,
): Effect.Effect<Pick<IntegrationRequestLine, "projectId" | "threadId">> => {
  if (typeof input !== "object" || input === null) return Effect.succeed({});
  const { threadId, threadIds, projectId } = input as Readonly<Record<string, unknown>>;
  const { getThreadShellById, getProjectShellById } = projections;
  const known = <Id extends string>(
    ids: ReadonlyArray<unknown>,
    exists: (id: Id) => Effect.Effect<boolean>,
  ) =>
    Effect.filter(
      ids.filter((id): id is Id => typeof id === "string").slice(0, LOGGED_THREADS_MAX),
      exists,
    );
  return Effect.gen(function* () {
    const threads = yield* known<ThreadId>(
      [threadId, ...(Array.isArray(threadIds) ? threadIds : [])],
      (id) =>
        getThreadShellById(id).pipe(
          Effect.map(Option.isSome),
          Effect.orElseSucceed(() => false),
        ),
    );
    const projects = yield* known<ProjectId>([projectId], (id) =>
      getProjectShellById(id).pipe(
        Effect.map(Option.isSome),
        Effect.orElseSucceed(() => false),
      ),
    );
    return {
      ...(projects.length === 0 ? {} : { projectId: projects.join(",") }),
      ...(threads.length === 0 ? {} : { threadId: threads.join(",") }),
    };
  });
};
