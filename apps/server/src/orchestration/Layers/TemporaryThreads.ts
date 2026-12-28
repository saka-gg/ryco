/**
 * Temporary chats on the boot path are one import: everything about them
 * (`temporaryThreadServices.ts`) loads once commands are ready, so it stays off the boot closure
 * (serverBundleBoundaries.test.ts).
 *
 * @module TemporaryThreads
 */
import { Cause, Effect, Layer } from "effect";

import { ServerRuntimeStartup } from "../../serverRuntimeStartup.ts";

export const TemporaryThreadsLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const startup = yield* ServerRuntimeStartup;
    yield* Effect.forkScoped(
      startup.awaitCommandReady.pipe(
        Effect.andThen(Effect.promise(() => import("../temporaryThreadServices.ts"))),
        Effect.flatMap(({ runNodeTemporaryThreads }) => runNodeTemporaryThreads),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logError("temporary chats are no longer deleted", {
                cause: Cause.pretty(cause),
              }),
        ),
      ),
    );
  }),
);
