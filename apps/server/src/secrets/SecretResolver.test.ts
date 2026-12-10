import type { ProviderInstanceEnvironment } from "@ryco/contracts";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Logger, Option, Redacted, Scope, Stream } from "effect";
import { TestClock } from "effect/testing";

import { mergeProviderInstanceEnvironment } from "../provider/ProviderInstanceEnvironment.ts";
import { SecretResolutionError, type SecretProvider } from "./SecretProvider.ts";
import { makeSecretResolver } from "./secretResolverCore.ts";
import {
  resolveProviderInstanceEnvironment,
  resolveSecretSettingValue,
} from "./secretSettingValue.ts";

const SECRET = "sk-test-0123456789-never-shown";
const REFERENCE = "op://Work/Anthropic/credential";

/** A provider over a map; `locked` makes every read fail as a locked vault would. */
const fakeProvider = (values: Record<string, string>) => {
  const state = { reads: 0, locked: false };
  const provider: SecretProvider = {
    kind: "onePassword",
    read: (parsed) =>
      Effect.suspend(() => {
        state.reads += 1;
        if (state.locked) {
          return Effect.fail(
            new SecretResolutionError({
              provider: "onePassword",
              reference: parsed.reference,
              state: "locked",
              message: "1Password is locked or not signed in on this node.",
            }),
          );
        }
        const value = values[parsed.reference];
        return value === undefined
          ? Effect.fail(
              new SecretResolutionError({
                provider: "onePassword",
                reference: parsed.reference,
                state: "notFound",
                message: `1Password has nothing at ${parsed.reference}.`,
              }),
            )
          : Effect.succeed(Redacted.make(value));
      }),
  };
  return { provider, state };
};

/** Every log line the effect writes, as text. */
const captureLogs = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const lines: string[] = [];
    const logger = Logger.make(({ message }) => {
      lines.push(JSON.stringify(message));
    });
    const result = yield* effect.pipe(
      Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
      Effect.result,
    );
    return { result, lines };
  });

describe("SecretResolver", () => {
  it.effect("caches a resolved value in memory for its TTL only", () =>
    Effect.gen(function* () {
      const { provider, state } = fakeProvider({ [REFERENCE]: SECRET });
      let now = 1_000;
      const resolver = yield* makeSecretResolver({
        providers: [provider],
        ttlMs: 60_000,
        now: () => now,
      });
      assert.equal(Redacted.value(yield* resolver.resolve(REFERENCE)), SECRET);
      yield* resolver.resolve(REFERENCE);
      assert.equal(state.reads, 1);
      now += 60_001;
      yield* resolver.resolve(REFERENCE);
      assert.equal(state.reads, 2);
      yield* resolver.invalidate();
      yield* resolver.resolve(REFERENCE);
      assert.equal(state.reads, 3);
    }),
  );

  it.effect("shares one provider read between concurrent uses", () =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      let reads = 0;
      const provider: SecretProvider = {
        kind: "onePassword",
        read: () =>
          Effect.sync(() => {
            reads += 1;
          }).pipe(Effect.andThen(Deferred.await(gate)), Effect.as(Redacted.make(SECRET))),
      };
      const resolver = yield* makeSecretResolver({ providers: [provider] });
      const fibers = yield* Effect.forEach([1, 2, 3], () =>
        Effect.forkChild(resolver.resolve(REFERENCE)),
      );
      yield* Effect.yieldNow;
      yield* Deferred.succeed(gate, undefined);
      for (const fiber of fibers) assert.equal(Redacted.value(yield* Fiber.join(fiber)), SECRET);
      assert.equal(reads, 1);
    }),
  );

  it.effect("does not cache a failure, and announces the recovery once it resolves", () =>
    Effect.gen(function* () {
      const { provider, state } = fakeProvider({ [REFERENCE]: SECRET });
      const resolver = yield* makeSecretResolver({ providers: [provider] });
      const recovered = yield* Deferred.make<void>();
      yield* resolver.recoveries.pipe(
        Stream.take(1),
        Stream.runForEach(() => Deferred.succeed(recovered, undefined)),
        Effect.forkChild,
      );
      yield* Effect.yieldNow;

      state.locked = true;
      const locked = yield* resolver.resolve(REFERENCE).pipe(Effect.flip);
      assert.equal(locked.state, "locked");
      assert.isFalse(yield* Deferred.isDone(recovered));

      state.locked = false;
      yield* resolver.resolve(REFERENCE);
      yield* Deferred.await(recovered);
      assert.equal(state.reads, 2);
    }),
  );

  it.effect("checks references without returning, logging or tracing a value", () =>
    Effect.gen(function* () {
      const { provider, state } = fakeProvider({ [REFERENCE]: SECRET });
      const resolver = yield* makeSecretResolver({ providers: [provider] });
      const { result, lines } = yield* captureLogs(
        Effect.gen(function* () {
          const first = yield* resolver.check([REFERENCE, "op://Work/Missing/credential", "plain"]);
          state.locked = true;
          const refreshed = yield* resolver.check([REFERENCE], { refresh: true });
          return { first, refreshed };
        }),
      );
      assert.equal(result._tag, "Success");
      if (result._tag !== "Success") return;
      const { first, refreshed } = result.success;
      assert.deepEqual(
        first.map((status) => [status.reference, status.provider, status.state]),
        [
          [REFERENCE, "onePassword", "resolved"],
          ["op://Work/Missing/credential", "onePassword", "notFound"],
          ["plain", null, "invalid"],
        ],
      );
      assert.equal(refreshed[0]?.state, "locked");
      // The value appears in no answer and no log line; failures were logged by reference.
      assert.notInclude(JSON.stringify(result.success), SECRET);
      assert.notInclude(lines.join("\n"), SECRET);
      assert.isTrue(lines.some((line) => line.includes("op://Work/Missing/credential")));
    }),
  );

  it.effect("resolves provider environments, naming the variable that fails", () =>
    Effect.gen(function* () {
      const { provider, state } = fakeProvider({ [REFERENCE]: SECRET });
      const shape = yield* makeSecretResolver({ providers: [provider] });
      const resolver = Option.some(shape);
      const environment: ProviderInstanceEnvironment = [
        { name: "ANTHROPIC_API_KEY", value: REFERENCE, sensitive: true },
        { name: "ANTHROPIC_BASE_URL", value: "https://example.test", sensitive: false },
      ];

      // Without resolution a reference never reaches a process, neither as itself nor as "".
      const unresolved = mergeProviderInstanceEnvironment(environment, { PATH: "/bin" });
      assert.isFalse("ANTHROPIC_API_KEY" in unresolved);
      assert.equal(unresolved.ANTHROPIC_BASE_URL, "https://example.test");

      const resolved = yield* resolveProviderInstanceEnvironment(resolver, environment);
      assert.equal(resolved[0]?.value, SECRET);
      assert.equal(mergeProviderInstanceEnvironment(resolved, {}).ANTHROPIC_API_KEY, SECRET);

      state.locked = true;
      yield* shape.invalidate();
      const error = yield* resolveProviderInstanceEnvironment(resolver, environment).pipe(
        Effect.flip,
      );
      assert.equal(error.variable, "ANTHROPIC_API_KEY");
      assert.match(error.message, /^Could not read ANTHROPIC_API_KEY from 1Password: /u);
      assert.notInclude(error.message, SECRET);
    }),
  );

  it.effect("passes literals through and refuses references without a resolver", () =>
    Effect.gen(function* () {
      assert.equal(
        yield* resolveSecretSettingValue(Option.none(), "literal-token"),
        "literal-token",
      );
      const error = yield* resolveSecretSettingValue(Option.none(), ` ${REFERENCE} `).pipe(
        Effect.flip,
      );
      assert.equal(error.state, "unavailable");
    }),
  );

  it.effect("notices a rotated value by its keyed hash, without logging either value", () =>
    Effect.gen(function* () {
      const values: Record<string, string> = { [REFERENCE]: SECRET };
      const { provider } = fakeProvider(values);
      const resolver = yield* makeSecretResolver({ providers: [provider] });
      const rotated: string[] = [];
      yield* resolver.rotations.pipe(
        Stream.runForEach((reference) => Effect.sync(() => rotated.push(reference))),
        Effect.forkChild,
      );
      yield* Effect.yieldNow;

      const { lines } = yield* captureLogs(
        Effect.gen(function* () {
          assert.isUndefined(yield* resolver.fingerprint(REFERENCE));
          yield* resolver.resolve(REFERENCE);
          const first = yield* resolver.fingerprint(REFERENCE);
          // The same value read again is no rotation.
          yield* resolver.check([REFERENCE], { refresh: true });
          assert.equal(yield* resolver.fingerprint(REFERENCE), first);
          values[REFERENCE] = "sk-rotated-value-never-shown";
          yield* resolver.check([REFERENCE], { refresh: true });
          const second = yield* resolver.fingerprint(REFERENCE);
          assert.notEqual(second, first);
          // A fingerprint is a keyed hash: it holds neither value.
          assert.notInclude(`${first}${second}`, SECRET);
          assert.notInclude(`${first}${second}`, "sk-rotated");
          yield* Effect.yieldNow;
        }),
      );
      assert.deepEqual(rotated, [REFERENCE]);
      assert.notInclude(lines.join("\n"), SECRET);
      assert.notInclude(lines.join("\n"), "sk-rotated");
      assert.isTrue(lines.some((line) => line.includes("secret reference value changed")));
    }),
  );

  it.effect("peeks without reading, and warms a reference in the background", () =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      const provider: SecretProvider = {
        kind: "onePassword",
        read: () => Deferred.await(gate).pipe(Effect.as(Redacted.make(SECRET))),
      };
      const scope = yield* Scope.make();
      const resolver = yield* makeSecretResolver({ providers: [provider], scope });
      assert.deepEqual(yield* resolver.peek(REFERENCE), { state: "unread" });
      yield* resolver.warm(REFERENCE);
      yield* Effect.yieldNow;
      assert.deepEqual(yield* resolver.peek(REFERENCE), { state: "pending" });
      yield* Deferred.succeed(gate, undefined);
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      assert.deepEqual(yield* resolver.peek(REFERENCE), { state: "cached" });
      yield* Scope.close(scope, Exit.void);
    }),
  );

  it.effect("re-reads on a timer only the references whose provider never prompts", () =>
    Effect.gen(function* () {
      const silent = fakeProvider({ [REFERENCE]: SECRET });
      const prompting = { reads: 0 };
      const keychain: SecretProvider = {
        kind: "keychain",
        read: () =>
          Effect.sync(() => {
            prompting.reads += 1;
            return Redacted.make(SECRET);
          }),
      };
      const scope = yield* Scope.make();
      const resolver = yield* makeSecretResolver({
        providers: [{ ...silent.provider, readsSilently: () => true }, keychain],
        scope,
        refreshEveryMs: 60_000,
      });
      yield* resolver.resolve(REFERENCE);
      yield* resolver.resolve("keychain://ryco/token");
      assert.equal(silent.state.reads, 1);
      assert.equal(prompting.reads, 1);
      yield* TestClock.adjust("61 seconds");
      assert.equal(silent.state.reads, 2);
      assert.equal(prompting.reads, 1);
      yield* Scope.close(scope, Exit.void);
    }),
  );

  it.effect.runIf(process.platform !== "win32")(
    "fails Windows Credential Manager references off Windows without loading a reader",
    () =>
      Effect.gen(function* () {
        const resolver = yield* makeSecretResolver();
        const error = yield* resolver.resolve("wincred://ryco-anthropic").pipe(Effect.flip);
        assert.equal(error.state, "unavailable");
        assert.equal(error.provider, "windowsCredential");
        assert.match(error.message, /only be read on a Windows node/u);
      }),
  );
});
