/**
 * One `pi --mode rpc` process: LF-framed JSON commands on stdin, responses matched by `id`, and
 * every other record (session events, extension UI requests) in arrival order on `events`.
 *
 * The process lives in the caller's scope. Closing the scope stops it (SIGTERM, then SIGKILL after
 * a grace period, to its whole process group); Pi treats SIGTERM as an orderly shutdown.
 *
 * @module PiRpcConnection
 */
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { withThreadAttribution } from "../../localServers/threadAttributionEnv.ts";
import { type AgentProcessPriorityShape, spawnAgentProcess } from "../agentProcessPriority.ts";
import {
  encodePiRecord,
  makePiJsonlFramer,
  parsePiRecord,
  PI_MAX_RECORD_CHARS,
  type PiRecord,
} from "./piJsonl.ts";

export class PiRpcError extends Schema.TaggedError<PiRpcError>()("PiRpcError", {
  /** The command (`prompt`, `get_state`…) or transport step (`spawn`, `read`, `write`). */
  operation: Schema.String,
  detail: Schema.String,
  /** True when the process is gone, so nothing sent to it can arrive. */
  transportClosed: Schema.optional(Schema.Boolean),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `Pi ${this.operation} failed: ${this.detail}`;
  }
}

export interface PiRpcSpawnOptions {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  /** The process's whole environment (no implicit inheritance). */
  readonly env: NodeJS.ProcessEnv;
  /** Marks the process (and everything it starts) as the thread's. */
  readonly threadId?: string | undefined;
  readonly processPriority?: AgentProcessPriorityShape | undefined;
  /** Largest record kept; longer ones are dropped. */
  readonly maxRecordChars?: number;
}

export interface PiRpcConnection {
  /**
   * Sends a command with a fresh id and waits for its response's `data`. Fails with the error
   * Pi reported (`success: false`), on timeout, or when the process ends first.
   */
  readonly request: (
    command: PiRecord,
    options?: { readonly timeoutMs?: number },
  ) => Effect.Effect<unknown, PiRpcError>;
  /** Writes a record that gets no response (`extension_ui_response`). */
  readonly send: (record: PiRecord) => Effect.Effect<void, PiRpcError>;
  /** Session events and extension UI requests, in order. Ends when the process ends. */
  readonly events: Stream.Stream<PiRecord>;
  /** The exit code once the process ended; undefined after a signal. */
  readonly exited: Effect.Effect<number | undefined>;
  /** Fails every pending request and stops reading; the scope still owns the process. */
  readonly close: Effect.Effect<void>;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const KILL_GRACE = Duration.seconds(3);
/** stderr is the CLI's diagnostics channel; the tail is kept only to explain an early exit. */
const STDERR_TAIL_CHARS = 2_000;

function describeResponseError(error: unknown): string {
  if (typeof error === "string" && error.trim().length > 0) return error.trim().slice(0, 500);
  try {
    return (JSON.stringify(error) ?? "unknown error").slice(0, 500);
  } catch {
    return "unknown error";
  }
}

export const makePiRpcConnection = (
  options: PiRpcSpawnOptions,
): Effect.Effect<
  PiRpcConnection,
  PiRpcError,
  ChildProcessSpawner.ChildProcessSpawner | Scope.Scope
> =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const scope = yield* Scope.Scope;
    const env =
      options.threadId === undefined
        ? options.env
        : withThreadAttribution(options.env, options.threadId);
    const child = yield* spawnAgentProcess(
      spawner,
      options.processPriority,
      ChildProcess.make(options.command, [...options.args], {
        cwd: options.cwd,
        env,
        extendEnv: false,
        shell: process.platform === "win32",
        // Pi quits on stdin EOF without running its shutdown handlers; the scope's SIGTERM is the
        // orderly stop.
        stdin: { stream: "pipe", endOnDone: false },
        killSignal: "SIGTERM",
        forceKillAfter: KILL_GRACE,
      }),
    ).pipe(
      Effect.mapError(
        (cause) =>
          new PiRpcError({
            operation: "spawn",
            detail: `Could not start ${options.command}: ${cause.message}`,
            transportClosed: true,
            cause,
          }),
      ),
    );

    const pending = new Map<string, Deferred.Deferred<unknown, PiRpcError>>();
    const events = yield* Queue.unbounded<PiRecord, Cause.Done>();
    const outgoing = yield* Queue.unbounded<Uint8Array, Cause.Done>();
    const exitCode = yield* Deferred.make<number | undefined>();
    const closedError = yield* Deferred.make<PiRpcError>();
    let stderrTail = "";
    let nextId = 0;
    const encoder = new TextEncoder();

    const closeWith = (error: PiRpcError) =>
      Effect.gen(function* () {
        if (!(yield* Deferred.succeed(closedError, error))) return;
        for (const [id, deferred] of pending) {
          pending.delete(id);
          yield* Deferred.fail(deferred, error);
        }
        yield* Queue.end(events);
        yield* Queue.end(outgoing);
      });

    // A signal kill fails `exitCode`; it is an exit all the same.
    yield* child.exitCode.pipe(
      Effect.exit,
      Effect.flatMap((exit) =>
        Deferred.succeed(exitCode, Exit.isSuccess(exit) ? Number(exit.value) : undefined),
      ),
      Effect.forkIn(scope),
    );

    yield* child.stderr.pipe(
      Stream.decodeText(),
      Stream.runForEach((chunk) =>
        Effect.sync(() => {
          stderrTail = (stderrTail + chunk).slice(-STDERR_TAIL_CHARS);
        }),
      ),
      Effect.ignore,
      Effect.forkIn(scope),
    );

    const route = (record: PiRecord) =>
      Effect.gen(function* () {
        if (record.type === "response" && typeof record.id === "string") {
          const deferred = pending.get(record.id);
          if (deferred !== undefined) {
            pending.delete(record.id);
            if (record.success === true) {
              yield* Deferred.succeed(deferred, record.data);
            } else {
              yield* Deferred.fail(
                deferred,
                new PiRpcError({
                  operation: typeof record.command === "string" ? record.command : "request",
                  detail: describeResponseError(record.error),
                }),
              );
            }
            return;
          }
        }
        // Responses nobody waits for (a parse error, a late answer) are not events either.
        if (record.type === "response") return;
        yield* Queue.offer(events, record);
      });

    const framer = makePiJsonlFramer(options.maxRecordChars ?? PI_MAX_RECORD_CHARS);
    const handleLines = (chunk: {
      lines: ReadonlyArray<string>;
      droppedLengths: ReadonlyArray<number>;
    }) =>
      Effect.gen(function* () {
        for (const length of chunk.droppedLengths) {
          yield* Effect.logWarning("Dropped an oversized Pi RPC record.", { length });
        }
        for (const line of chunk.lines) {
          const record = parsePiRecord(line);
          if (record !== undefined) yield* route(record);
        }
      });

    yield* child.stdout.pipe(
      Stream.decodeText(),
      Stream.runForEach((text) => handleLines(framer.push(text))),
      Effect.andThen(handleLines(framer.flush())),
      Effect.exit,
      Effect.flatMap(() =>
        Effect.gen(function* () {
          // Stdout closes as the process exits; wait briefly so the error can name the exit code.
          const code = yield* Deferred.await(exitCode).pipe(
            Effect.timeoutOption(Duration.millis(500)),
          );
          const exitText =
            code._tag === "Some"
              ? code.value === undefined
                ? "Pi was stopped by a signal"
                : `Pi exited with code ${code.value}`
              : "Pi closed its output";
          const tail = stderrTail.trim().split("\n").slice(-3).join(" ").slice(0, 400);
          yield* closeWith(
            new PiRpcError({
              operation: "read",
              detail: tail.length > 0 ? `${exitText}: ${tail}` : `${exitText}.`,
              transportClosed: true,
            }),
          );
        }),
      ),
      Effect.forkIn(scope),
    );

    yield* Stream.fromQueue(outgoing).pipe(
      Stream.run(child.stdin),
      Effect.catchCause((cause) =>
        closeWith(
          new PiRpcError({
            operation: "write",
            detail: "Could not write to Pi.",
            transportClosed: true,
            cause,
          }),
        ),
      ),
      Effect.forkIn(scope),
    );

    const closed = Deferred.await(closedError).pipe(Effect.flatMap(Effect.fail));

    const send = (record: PiRecord): Effect.Effect<void, PiRpcError> =>
      Effect.gen(function* () {
        if (yield* Deferred.isDone(closedError)) return yield* closed;
        yield* Queue.offer(outgoing, encoder.encode(encodePiRecord(record)));
      });

    const request = (
      command: PiRecord,
      requestOptions?: { readonly timeoutMs?: number },
    ): Effect.Effect<unknown, PiRpcError> =>
      Effect.gen(function* () {
        const id = `ryco-${nextId++}`;
        const deferred = yield* Deferred.make<unknown, PiRpcError>();
        pending.set(id, deferred);
        const operation = typeof command.type === "string" ? command.type : "request";
        const timeoutMs = requestOptions?.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
        return yield* send({ ...command, id }).pipe(
          Effect.andThen(Deferred.await(deferred)),
          Effect.timeoutOrElse({
            duration: Duration.millis(timeoutMs),
            orElse: () =>
              Effect.fail(
                new PiRpcError({ operation, detail: `No answer within ${timeoutMs}ms.` }),
              ),
          }),
          Effect.ensuring(Effect.sync(() => pending.delete(id))),
        );
      });

    yield* Scope.addFinalizer(
      scope,
      closeWith(
        new PiRpcError({
          operation: "close",
          detail: "The Pi session ended.",
          transportClosed: true,
        }),
      ),
    );

    return {
      request,
      send,
      events: Stream.fromQueue(events),
      exited: Deferred.await(exitCode),
      close: closeWith(
        new PiRpcError({
          operation: "close",
          detail: "The Pi session ended.",
          transportClosed: true,
        }),
      ),
    } satisfies PiRpcConnection;
  });
