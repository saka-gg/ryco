import { promisify } from "node:util";
import * as Zlib from "node:zlib";

import type {
  OrchestrationEvent,
  OrchestrationShellSettlementPolicy,
  OrchestrationShellSnapshot,
} from "@ryco/contracts";
import { Effect, Option, Schema } from "effect";
import {
  ThreadReadCacheBeginResponse,
  ThreadReadCacheSnapshotResponse,
} from "@ryco/contracts/thread-read-cache-upload";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import type { HubIdentityRuntimeShape } from "./HubIdentityRuntime.ts";
import type { HubConnector } from "./HubConnector.ts";
import { fetchBoundedJson } from "../hubIdentity/BoundedHttp.ts";
import { createNodeProof, discardNodeProof, serializeWithNodeProof } from "./nodeProofPost.ts";
import {
  createThreadReadCachePublisher,
  THREAD_READ_CACHE_PUBLISH_INTERVAL_MS,
} from "./ThreadReadCachePublisher.ts";

class ThreadReadCacheHttpError extends Error {
  readonly status: number;
  constructor(status: number) {
    super("Cloud thread history synchronization failed.");
    this.status = status;
  }
}

export const THREAD_READ_CACHE_CHANGE_COALESCE_MS = 250;
/**
 * Least time between two uploads while changes keep coming (an agent streaming). A turn that starts
 * or ends is published at once (`isThreadReadCacheStatusChange`), so what the cloud shows lags a
 * running turn's output by at most this and whether a thread is working not at all.
 */
export const THREAD_READ_CACHE_MIN_PUBLISH_INTERVAL_MS = 5_000;
/**
 * Next check once a synchronization found nothing to upload. Domain events and the settlement rule
 * push their changes (`notifyChanged`), so this is only a backstop for what does not: a changed
 * node identity and the daily refresh. Until then an idle node reads no identity file and runs no
 * query. While offline the cheap connector check keeps the regular interval, so a reconnect is
 * published as soon as before.
 */
export const THREAD_READ_CACHE_IDLE_BACKSTOP_MS = 2 * 60_000;

const deflate = promisify(Zlib.deflate);

/**
 * A thread's session changed status (a turn started, is working, ended or failed) or a turn's diff
 * completed: publish now, so other devices see a thread start and stop working without the
 * streaming throttle's delay.
 */
export function isThreadReadCacheStatusChange(event: OrchestrationEvent): boolean {
  return event.type === "thread.turn-diff-completed" || event.type === "thread.session-set";
}

/**
 * A temporary chat never leaves its node: the cloud keeps no history of it, and one that becomes
 * temporary leaves the next index, which removes what was saved.
 */
function withoutTemporaryThreads(shell: OrchestrationShellSnapshot): OrchestrationShellSnapshot {
  return shell.threads.some((thread) => thread.temporary !== undefined)
    ? { ...shell, threads: shell.threads.filter((thread) => thread.temporary === undefined) }
    : shell;
}

/** Opt-in content synchronization, independent of relay channel and heartbeat work. */
export function startThreadReadCacheSync(deps: {
  readonly hubOrigin: string;
  readonly identity: HubIdentityRuntimeShape;
  readonly connector: HubConnector;
  readonly query: ProjectionSnapshotQueryShape;
  /** The node's settlement rule, which the published shell carries for cold clients. */
  readonly readSettlementPolicy?: () => Promise<OrchestrationShellSettlementPolicy | undefined>;
  readonly reportFailure: () => void;
}) {
  let stopped = false;
  let currentNodeId: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | null = null;
  let failures = 0;
  let changed = false;
  let scheduledAt = Infinity;
  let lastStartedAt = -Infinity;
  let urgent = false;
  /** Upload forms this generation's `begin` announced (`THREAD_READ_CACHE_FEATURES`). */
  let hubFeatures: ReadonlyArray<string> = [];
  const abort = new AbortController();
  // Identity/key-store operations do not expose cancellation. Detach their
  // result on shutdown so they cannot hold the server's scope open; the post
  // fence below still prevents a late proof from publishing anything.
  const untilStopped = <T>(operation: () => Promise<T>): Promise<T> =>
    new Promise((resolve, reject) => {
      const cancelled = () => {
        abort.signal.removeEventListener("abort", cancelled);
        reject(new ThreadReadCacheHttpError(0));
      };
      if (stopped) {
        cancelled();
        return;
      }
      abort.signal.addEventListener("abort", cancelled, { once: true });
      void Promise.resolve()
        .then(() => {
          if (stopped) throw new ThreadReadCacheHttpError(0);
          return operation();
        })
        .then(
          (value) => {
            abort.signal.removeEventListener("abort", cancelled);
            resolve(value);
          },
          (error: unknown) => {
            abort.signal.removeEventListener("abort", cancelled);
            reject(error);
          },
        );
    });
  const post = async (action: "begin" | "snapshot", body: Record<string, unknown>) => {
    const expectedNode = currentNodeId;
    const proof = await untilStopped(() =>
      createNodeProof(deps, () => {
        if (stopped) throw new ThreadReadCacheHttpError(0);
      }).then((created) => {
        // A proof that arrives after the stop is never sent (untilStopped already settled).
        if (stopped) {
          discardNodeProof(created);
          throw new ThreadReadCacheHttpError(0);
        }
        return created;
      }),
    );
    if (
      stopped ||
      expectedNode === null ||
      proof.nodeId !== expectedNode ||
      deps.connector.status().state !== "online"
    ) {
      discardNodeProof(proof);
      throw new ThreadReadCacheHttpError(0);
    }
    const json = serializeWithNodeProof(proof, body);
    // Compressed only for a Hub that announced it; the inflated body keeps the plain limit.
    const compress = action === "snapshot" && hubFeatures.includes("deflate");
    const payload = compress ? new Uint8Array(await deflate(json)) : json;
    if (stopped) throw new ThreadReadCacheHttpError(0);
    const response = await fetchBoundedJson(
      fetch,
      `${deps.hubOrigin}/api/node/thread-cache/${action}`,
      {
        method: "POST",
        redirect: "error",
        signal: abort.signal,
        headers: compress
          ? { "content-type": "application/json", "content-encoding": "deflate" }
          : { "content-type": "application/json" },
        body: payload,
      },
      (failure) => {
        throw new ThreadReadCacheHttpError(
          failure.kind === "invalid_response" ? failure.status : 0,
        );
      },
    );
    if (!response.ok) throw new ThreadReadCacheHttpError(response.status);
    return response.value;
  };
  const publisher = createThreadReadCachePublisher({
    nodeId: () => (stopped || deps.connector.status().state !== "online" ? null : currentNodeId),
    now: Date.now,
    readSequence: async () =>
      (await Effect.runPromise(deps.query.getSnapshotSequence(), { signal: abort.signal }))
        .snapshotSequence,
    readShell: async () => {
      // The node's shared thread list: patched from events, not rebuilt per sequence change.
      const shell = withoutTemporaryThreads(
        await Effect.runPromise(deps.query.getShellSnapshot(), { signal: abort.signal }),
      );
      const settlementPolicy = await deps.readSettlementPolicy?.();
      return settlementPolicy === undefined ? shell : { ...shell, settlementPolicy };
    },
    readThread: async (threadId) => {
      // Never load the full history merely to populate a bounded cloud preview.
      if (!deps.query.getThreadWindow) return null;
      const result = await Effect.runPromise(
        deps.query
          .getThreadWindow({
            threadId,
            limits: { messages: 150, proposedPlans: 1, activities: 1, checkpoints: 1 },
          })
          .pipe(Effect.option),
        { signal: abort.signal },
      );
      return Option.isNone(result)
        ? null
        : {
            revision: result.value.snapshotSequence,
            messages: result.value.thread.messages,
          };
    },
    begin: async () => {
      hubFeatures = [];
      const value = await post("begin", {});
      const decoded = Schema.decodeUnknownOption(ThreadReadCacheBeginResponse)(value);
      if (Option.isNone(decoded)) throw new ThreadReadCacheHttpError(0);
      hubFeatures = decoded.value.features ?? [];
      return { generation: decoded.value.generation, features: hubFeatures };
    },
    upload: async (generation, items) => {
      const value = await post("snapshot", { generation, items });
      const decoded = Schema.decodeUnknownOption(ThreadReadCacheSnapshotResponse)(value);
      return Option.isSome(decoded) ? (decoded.value.stalePatches ?? []) : [];
    },
  });
  const tick = async () => {
    let delay = THREAD_READ_CACHE_PUBLISH_INTERVAL_MS;
    try {
      if (deps.connector.status().state === "online") {
        const state = await untilStopped(() => deps.identity.readState());
        currentNodeId =
          state.activeNode?.hubOrigin === deps.hubOrigin ? state.activeNode.nodeId : null;
        const uploaded = await publisher.synchronize();
        failures = 0;
        // An upload may have left threads crowded out of its batch: keep going at the interval.
        if (!uploaded && currentNodeId !== null) delay = THREAD_READ_CACHE_IDLE_BACKSTOP_MS;
      } else {
        currentNodeId = null;
      }
    } catch (error) {
      failures++;
      if (error instanceof ThreadReadCacheHttpError && error.status === 409) publisher.reset();
      delay = Math.min(60_000, THREAD_READ_CACHE_PUBLISH_INTERVAL_MS * 2 ** Math.min(failures, 4));
      if (error instanceof ThreadReadCacheHttpError && [401, 403, 404].includes(error.status))
        delay = 60_000;
      if (!stopped && failures === 1) {
        try {
          deps.reportFailure();
        } catch {
          /* Diagnostics cannot interrupt synchronization. */
        }
      }
    }
    return delay;
  };
  const schedule = (delay: number) => {
    if (stopped) return;
    const due = Date.now() + delay;
    if (timer !== undefined && scheduledAt <= due) return;
    if (timer !== undefined) clearTimeout(timer);
    scheduledAt = due;
    timer = setTimeout(run, delay);
  };
  const changeDelay = () =>
    urgent
      ? THREAD_READ_CACHE_CHANGE_COALESCE_MS
      : Math.max(
          THREAD_READ_CACHE_CHANGE_COALESCE_MS,
          lastStartedAt + THREAD_READ_CACHE_MIN_PUBLISH_INTERVAL_MS - Date.now(),
        );
  const run = () => {
    timer = undefined;
    scheduledAt = Infinity;
    if (stopped || inFlight !== null) return;
    changed = false;
    urgent = false;
    lastStartedAt = Date.now();
    inFlight = tick().then((delay) => {
      inFlight = null;
      schedule(changed && failures === 0 ? changeDelay() : delay);
    });
  };
  /** Something the cloud cache shows may have changed: publish again soon. */
  const notifyChanged = (event?: OrchestrationEvent) => {
    if (stopped) return;
    changed = true;
    if (event !== undefined && isThreadReadCacheStatusChange(event)) urgent = true;
    // A domain-event storm must never bypass the failed upload's retry budget.
    if (inFlight === null && failures === 0) schedule(changeDelay());
  };
  /** The node's settlement rule changed: the published shell must carry the new one. */
  const notifySettlementPolicyChanged = () => {
    if (stopped) return;
    publisher.invalidateShell();
    changed = true;
    if (inFlight === null && failures === 0) schedule(changeDelay());
  };
  schedule(THREAD_READ_CACHE_PUBLISH_INTERVAL_MS);
  const stop = async () => {
    stopped = true;
    publisher.stop();
    abort.abort();
    if (timer !== undefined) clearTimeout(timer);
    await inFlight;
  };
  return Object.assign(stop, { notifyChanged, notifySettlementPolicyChanged });
}
