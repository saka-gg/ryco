import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option, Redacted } from "effect";
import type { HttpClientRequest } from "effect/http";

import { SecretResolutionError, type SecretProvider } from "../secrets/SecretProvider.ts";
import { SecretResolver } from "../secrets/SecretResolver.ts";
import { makeSecretResolver } from "../secrets/secretResolverCore.ts";
import * as BitbucketApi from "./BitbucketApi.ts";
import { makeLayer as makeBitbucketLayer } from "./bitbucketApiTestLayer.ts";
import * as ForgejoApi from "./ForgejoApi.ts";
import { makeForgejoApiTestLayer } from "./forgejoApiTestLayer.ts";

/**
 * RYCO_BITBUCKET_* and RYCO_FORGEJO_TOKEN given as secret references: read through the node's
 * resolver when a request needs them, reported as pending or failed by the status reads, and
 * never part of an auth status, a discovery answer or an error.
 */

const SECRET = "forge-token-secret-never-shown";
const REFERENCE = "op://Work/Forge/token";

type Mode = "hold" | "locked" | "open";

const fakeOnePassword = (mode: Mode) => {
  const state = { reads: 0 };
  const provider: SecretProvider = {
    kind: "onePassword",
    read: (parsed) =>
      Effect.suspend(() => {
        state.reads += 1;
        if (mode === "hold") return Effect.never;
        if (mode === "locked") {
          return Effect.fail(
            new SecretResolutionError({
              provider: "onePassword",
              reference: parsed.reference,
              state: "locked",
              message: "1Password is locked or not signed in on this node.",
            }),
          );
        }
        return Effect.succeed(Redacted.make(SECRET));
      }),
  };
  return { provider, state };
};

const resolverLayer = (provider: SecretProvider) =>
  Layer.effect(
    SecretResolver,
    Effect.flatMap(Effect.scope, (scope) => makeSecretResolver({ providers: [provider], scope })),
  );

const authorizationOf = (request: HttpClientRequest.HttpClientRequest | undefined) =>
  request?.headers["authorization"];

/** Lets the resolver's background read finish. */
const settle = Effect.forEach(Array.from({ length: 50 }), () => Effect.yieldNow, {
  discard: true,
});

describe("Forgejo token as a secret reference", () => {
  const env = { RYCO_FORGEJO_BASE_URL: "https://codeberg.test", RYCO_FORGEJO_TOKEN: REFERENCE };
  const forgejo = (mode: Mode) => {
    const onePassword = fakeOnePassword(mode);
    const { execute, layer } = makeForgejoApiTestLayer({
      env,
      response: () => Response.json({ login: "alice" }),
    });
    return {
      execute,
      onePassword,
      layer: layer.pipe(Layer.provide(resolverLayer(onePassword.provider))),
    };
  };

  it.effect("reports pending instead of waiting for an unanswered prompt", () => {
    const { execute, layer } = forgejo("hold");
    return Effect.gen(function* () {
      const api = yield* ForgejoApi.ForgejoApi;
      const auth = yield* api.probeAuth;
      assert.equal(auth.status, "unknown");
      assert.match(Option.getOrThrow(auth.detail), /^Reading RYCO_FORGEJO_TOKEN from 1Password\./u);
      assert.deepEqual(yield* api.secretReferenceStatus!, [
        { variable: "RYCO_FORGEJO_TOKEN", reference: REFERENCE, state: "pending" },
      ]);
      // No request went out without the token.
      assert.equal(execute.mock.calls.length, 0);
    }).pipe(Effect.provide(layer));
  });

  it.effect("sends the resolved token and keeps it out of the auth status", () => {
    const { execute, layer } = forgejo("open");
    return Effect.gen(function* () {
      const api = yield* ForgejoApi.ForgejoApi;
      yield* api.probeAuth;
      yield* settle;
      const auth = yield* api.probeAuth;
      assert.equal(auth.status, "authenticated");
      assert.deepEqual(yield* api.secretReferenceStatus!, []);
      assert.equal(authorizationOf(execute.mock.calls.at(-1)?.[0]), `token ${SECRET}`);
      assert.notInclude(JSON.stringify(auth), SECRET);
    }).pipe(Effect.provide(layer));
  });

  it.effect("reports a failed reference, and a request fails naming the variable only", () => {
    const { execute, layer, onePassword } = forgejo("locked");
    return Effect.gen(function* () {
      const api = yield* ForgejoApi.ForgejoApi;
      yield* api.probeAuth;
      yield* settle;
      const auth = yield* api.probeAuth;
      assert.equal(auth.status, "unauthenticated");
      assert.equal(
        Option.getOrThrow(auth.detail),
        "Could not read RYCO_FORGEJO_TOKEN from 1Password: 1Password is locked or not signed in on this node.",
      );
      const [failed] = yield* api.secretReferenceStatus!;
      assert.equal(failed?.state, "failed");
      assert.equal(failed?.failure, "locked");
      // Showing the status again does not read again (no second prompt).
      const reads = onePassword.state.reads;
      yield* api.probeAuth;
      assert.equal(onePassword.state.reads, reads);

      const error = yield* api.getPullRequest({ cwd: "/repo", reference: "#1" }).pipe(Effect.flip);
      assert.include(error.message, "RYCO_FORGEJO_TOKEN");
      assert.equal(execute.mock.calls.length, 0);
    }).pipe(Effect.provide(layer));
  });
});

describe("Bitbucket variables as secret references", () => {
  const env = {
    RYCO_BITBUCKET_API_BASE_URL: "https://api.test.local/2.0",
    RYCO_BITBUCKET_EMAIL: "you@example.com",
    RYCO_BITBUCKET_API_TOKEN: REFERENCE,
  };
  const bitbucket = (mode: Mode) => {
    const onePassword = fakeOnePassword(mode);
    const { execute, layer } = makeBitbucketLayer({
      env,
      response: () => Response.json({ username: "alice" }),
    });
    return { execute, layer: layer.pipe(Layer.provide(resolverLayer(onePassword.provider))) };
  };

  it.effect("reports pending, then authenticates with the resolved token", () =>
    Effect.gen(function* () {
      const held = bitbucket("hold");
      yield* Effect.gen(function* () {
        const api = yield* BitbucketApi.BitbucketApi;
        const auth = yield* api.probeAuth;
        assert.equal(auth.status, "unknown");
        assert.match(
          Option.getOrThrow(auth.detail),
          /^Reading RYCO_BITBUCKET_API_TOKEN from 1Password\./u,
        );
        assert.deepEqual(yield* api.secretReferenceStatus!, [
          { variable: "RYCO_BITBUCKET_API_TOKEN", reference: REFERENCE, state: "pending" },
        ]);
        assert.equal(held.execute.mock.calls.length, 0);
      }).pipe(Effect.provide(held.layer));

      const open = bitbucket("open");
      yield* Effect.gen(function* () {
        const api = yield* BitbucketApi.BitbucketApi;
        yield* api.probeAuth;
        yield* settle;
        const auth = yield* api.probeAuth;
        assert.equal(auth.status, "authenticated");
        assert.equal(
          authorizationOf(open.execute.mock.calls.at(-1)?.[0]),
          `Basic ${Buffer.from(`you@example.com:${SECRET}`, "utf8").toString("base64")}`,
        );
        assert.notInclude(JSON.stringify(auth), SECRET);
        assert.deepEqual(yield* api.secretReferenceStatus!, []);
      }).pipe(Effect.provide(open.layer));
    }),
  );

  it.effect("reports a reference that does not resolve", () => {
    const { layer } = bitbucket("locked");
    return Effect.gen(function* () {
      const api = yield* BitbucketApi.BitbucketApi;
      yield* api.probeAuth;
      yield* settle;
      const auth = yield* api.probeAuth;
      assert.equal(auth.status, "unauthenticated");
      assert.match(
        Option.getOrThrow(auth.detail),
        /^Could not read RYCO_BITBUCKET_API_TOKEN from 1Password: /u,
      );
      assert.notInclude(JSON.stringify(auth), SECRET);
    }).pipe(Effect.provide(layer));
  });
});
