/**
 * The context handoff coordinator, loaded on first use: preparing and dispatching a handoff's
 * first turn (`ContextHandoffCoordinator.ts`) loads through `import()` with the first handoff turn
 * start, so it stays off the boot path (serverBundleBoundaries.test.ts). Startup recovery loads it
 * only when an earlier process left a handoff preparing or dispatching.
 *
 * @module ContextHandoffCoordinatorDeferred
 */
import { Effect, Layer } from "effect";

import { onFirstUse } from "../../onFirstUse.ts";
import { ContextHandoffRepository } from "../../persistence/Services/ContextHandoffs.ts";
import {
  ContextHandoffCoordinator,
  type ContextHandoffCoordinatorShape,
} from "../Services/ContextHandoffCoordinator.ts";

/** What this layer needs from the lazily loaded `ContextHandoffCoordinator.ts`; a test passes its own. */
export interface ContextHandoffCoordinatorModule<R> {
  readonly makeContextHandoffCoordinator: Effect.Effect<ContextHandoffCoordinatorShape, never, R>;
}

export const makeContextHandoffCoordinatorDeferred = <R>(
  load: () => Promise<ContextHandoffCoordinatorModule<R>>,
) =>
  Effect.gen(function* () {
    // What the coordinator is built with, captured when this layer is built.
    const services = yield* Effect.context<R>();
    const repository = yield* ContextHandoffRepository;
    let started = false;
    const coordinator = yield* onFirstUse(
      Effect.suspend(() => {
        started = true;
        return Effect.promise(load);
      }).pipe(
        Effect.flatMap((module) => module.makeContextHandoffCoordinator),
        Effect.provideContext(services),
      ),
    );
    // Recovery never fails (the coordinator logs what it could not settle); a start with nothing
    // left preparing or dispatching loads nothing. An unreadable list loads the coordinator,
    // whose own recovery reports it.
    const recover = () =>
      (started
        ? Effect.succeed(true)
        : repository.listRecoverable().pipe(
            Effect.map((records) => records.length > 0),
            Effect.orElseSucceed(() => true),
          )
      ).pipe(
        Effect.flatMap((needed) =>
          needed ? Effect.flatMap(coordinator, (service) => service.recover()) : Effect.void,
        ),
      );
    return ContextHandoffCoordinator.of({
      processTurnStart: (event, control) =>
        Effect.flatMap(coordinator, (service) => service.processTurnStart(event, control)),
      recover,
      abandonUnstartedTurnStart: (event, detail) =>
        Effect.flatMap(coordinator, (service) => service.abandonUnstartedTurnStart(event, detail)),
    });
  });

export const ContextHandoffCoordinatorDeferredLive = Layer.effect(
  ContextHandoffCoordinator,
  makeContextHandoffCoordinatorDeferred(() => import("./ContextHandoffCoordinator.ts")),
);
