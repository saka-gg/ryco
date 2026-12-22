import { Effect, Stream } from "effect";

/** No event payload, sequence, or activity-dependent timing leaves the Node through this stream. */
export type SelectedThreadRefresh =
  | { readonly kind: "snapshot-required" }
  | { readonly kind: "refresh" }
  | { readonly kind: "ended" };

const ended = { kind: "ended" } as const;

export function makeSelectedThreadRefresh(input: {
  readonly confirm: (signal: AbortSignal) => Promise<boolean>;
}): Stream.Stream<SelectedThreadRefresh> {
  const confirm = Effect.promise(input.confirm);
  return Stream.unwrap(
    Effect.map(confirm, (authorized) => {
      if (!authorized) return Stream.make(ended);
      // A hint means "re-read if useful", not "there was activity". A fixed cadence with
      // no event subscription prevents even hidden/unallowlisted events from creating hints.
      const body = Stream.tick("5 seconds").pipe(
        Stream.drop(1),
        Stream.mapEffect(() =>
          Effect.map(confirm, (ok): SelectedThreadRefresh => (ok ? { kind: "refresh" } : ended)),
        ),
        Stream.takeUntil((item) => item.kind === "ended"),
      );
      // Egress must recheck the same recipient/consent immediately before each delivery.
      return Stream.concat(Stream.make({ kind: "snapshot-required" } as const), body);
    }),
  );
}
