import type { ThreadId } from "@ryco/contracts";
import { Effect, Stream } from "effect";
import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";

/** Internal, projection invalidation only: never serialize global sequence or event payload. */
export type SelectedThreadRefresh =
  | { readonly kind: "snapshot-required" }
  | { readonly kind: "refresh" }
  | { readonly kind: "ended" };

const ended = { kind: "ended" } as const;

export function makeSelectedThreadRefresh(input: {
  readonly threadId: ThreadId;
  readonly engine: Pick<OrchestrationEngineShape, "subscribeDomainEvents">;
  readonly query: Pick<ProjectionSnapshotQueryShape, "getSnapshotSequence">;
  readonly confirm: (signal: AbortSignal) => Promise<boolean>;
}): Stream.Stream<SelectedThreadRefresh> {
  const confirm = Effect.promise(input.confirm);
  return Stream.unwrap(
    Effect.gen(function* () {
      if (!(yield* confirm)) return Stream.make(ended);
      // Open the scoped subscription first. A refresh arriving during the watermark read
      // is either represented by the mandatory fresh snapshot or remains buffered.
      const events = yield* input.engine.subscribeDomainEvents;
      const snapshot = yield* input.query.getSnapshotSequence().pipe(
        Effect.timeout("2 seconds"),
        Effect.orElseSucceed(() => null),
      );
      if (!snapshot || !(yield* confirm)) return Stream.make(ended);
      const changed = events.pipe(
        Stream.filter(
          (event) =>
            event.sequence > snapshot.snapshotSequence &&
            event.aggregateKind === "thread" &&
            event.aggregateId === input.threadId &&
            (event.type === "thread.message-sent" ||
              (event.type === "thread.activity-appended" &&
                event.payload.activity.kind === "tool.completed") ||
              event.type === "thread.deleted" ||
              event.type === "thread.trashed" ||
              event.type === "thread.archived" ||
              event.type === "thread.hidden" ||
              event.type === "thread.project-moved"),
        ),
        // Invalidations are interchangeable; slow readers need a current snapshot, not a queue
        // of old changes. Buffer only void after the selected thread/allowed-event filter.
        Stream.map(() => true),
        Stream.buffer({ capacity: 1, strategy: "sliding" }),
      );
      const periodic = Stream.tick("1 second").pipe(Stream.map(() => false));
      const body = Stream.merge(changed, periodic).pipe(
        Stream.mapEffect((changed) =>
          confirm.pipe(
            Effect.map((ok): SelectedThreadRefresh | null =>
              !ok ? ended : changed ? { kind: "refresh" } : null,
            ),
          ),
        ),
        Stream.filter((item): item is SelectedThreadRefresh => item !== null),
        Stream.takeUntil((item) => item.kind === "ended"),
      );
      // Egress must recheck the same recipient/consent immediately before each delivery.
      return Stream.concat(Stream.make({ kind: "snapshot-required" } as const), body);
    }),
  );
}
