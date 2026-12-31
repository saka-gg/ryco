import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";

import { sideQuestionEnvironment } from "../textGeneration/SideQuestionIsolation.ts";
import {
  checkCodexApiEndpoint,
  codexApiBaseUrl,
  codexApiEndpointArgs,
  codexAppServerArgs,
  hasCodexApiEndpoint,
  makeCodexApiEndpointCatalog,
  withCodexApiEndpoint,
} from "./codexApiEndpoint.ts";
import type { ServerProviderDraft } from "./providerSnapshot.ts";

const hub = { apiBaseUrl: "http://127.0.0.1:8317", apiKey: "sk-hub-key" };

describe("codexApiBaseUrl", () => {
  it.each([
    ["", undefined],
    ["  ", undefined],
    ["http://127.0.0.1:8317", "http://127.0.0.1:8317/v1"],
    ["http://127.0.0.1:8317/", "http://127.0.0.1:8317/v1"],
    ["http://127.0.0.1:8317/v1/", "http://127.0.0.1:8317/v1"],
    ["http://127.0.0.1:8317/management.html", "http://127.0.0.1:8317/v1"],
    ["http://[::1]:8317", "http://[::1]:8317/v1"],
    ["https://gateway.example.test/openai/v1", "https://gateway.example.test/openai/v1"],
    ["127.0.0.1:8317", null],
    ["ftp://127.0.0.1", null],
    ["https://user:secret@gateway.example.test/v1", null],
    ["https://gateway.example.test/v1?key=secret", null],
    ["https://gateway.example.test/a&calc", null],
    ["https://gateway.example.test/%PATH%", null],
  ])("reads %j as %j", (apiBaseUrl, expected) => {
    assert.strictEqual(codexApiBaseUrl({ apiBaseUrl }), expected);
  });
});

describe("withCodexApiEndpoint", () => {
  it("selects the endpoint by arguments that never hold the key", () => {
    const environment = withCodexApiEndpoint({ PATH: "/bin" }, hub);
    const args = codexAppServerArgs(environment);

    assert.isTrue(hasCodexApiEndpoint(environment));
    assert.deepStrictEqual(args, [
      "app-server",
      "--config",
      "model_provider=ryco_api",
      "--config",
      "model_providers.ryco_api.name=ryco_api",
      "--config",
      "model_providers.ryco_api.base_url=http://127.0.0.1:8317/v1",
      "--config",
      "model_providers.ryco_api.wire_api=responses",
      "--config",
      "model_providers.ryco_api.env_key=CODEX_API_ENDPOINT_KEY",
      "--config",
      "shell_environment_policy.set.CODEX_API_ENDPOINT_KEY=",
    ]);
    assert.notInclude(args.join(" "), hub.apiKey);
    assert.strictEqual(environment.CODEX_API_ENDPOINT_KEY, hub.apiKey);
  });

  it("names no key variable without a key", () => {
    const environment = withCodexApiEndpoint({}, { ...hub, apiKey: "" });
    assert.notInclude(codexApiEndpointArgs(environment).join(" "), "CODEX_API_ENDPOINT_KEY");
  });

  it("leaves an instance without an endpoint alone, and drops one inherited from another", () => {
    const direct = { apiBaseUrl: "", apiKey: "unused" };
    const environment = withCodexApiEndpoint(withCodexApiEndpoint({ PATH: "/bin" }, hub), direct);
    assert.deepStrictEqual(environment, { PATH: "/bin" });
    assert.deepStrictEqual(codexAppServerArgs(environment), ["app-server"]);
    assert.deepStrictEqual(codexAppServerArgs(undefined), ["app-server"]);
  });

  it("survives the environment filter of lightweight text generation", () => {
    const environment = withCodexApiEndpoint({ RYCO_HOME: "/x" }, hub);
    assert.deepInclude(sideQuestionEnvironment(environment), {
      CODEX_API_ENDPOINT_KEY: hub.apiKey,
    });
  });
});

describe("checkCodexApiEndpoint", () => {
  const ready = {
    status: "ready",
    auth: { status: "unknown" },
    models: [],
  } as unknown as ServerProviderDraft;
  const check = (
    status: number | "unreachable",
    options: { readonly apiKey?: string; readonly snapshot?: ServerProviderDraft } = {},
  ) => {
    const requests: Array<{ url: string; authorization: string | undefined }> = [];
    const client = HttpClient.make((request) => {
      requests.push({ url: request.url, authorization: request.headers.authorization });
      return status === "unreachable"
        ? Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({ request }),
            }),
          )
        : Effect.succeed(HttpClientResponse.fromWeb(request, new Response("{}", { status })));
    });
    return checkCodexApiEndpoint(
      options.snapshot ?? ready,
      withCodexApiEndpoint({}, { ...hub, apiKey: options.apiKey ?? hub.apiKey }),
    ).pipe(
      Effect.provideService(HttpClient.HttpClient, client),
      Effect.map((snapshot) => ({ snapshot, requests })),
    );
  };

  it.effect("names the endpoint once it accepted the key", () =>
    Effect.gen(function* () {
      const { snapshot, requests } = yield* check(200);
      assert.deepStrictEqual(requests, [
        { url: "http://127.0.0.1:8317/v1/models", authorization: "Bearer sk-hub-key" },
      ]);
      assert.strictEqual(snapshot.status, "ready");
      assert.deepStrictEqual(snapshot.auth, {
        status: "authenticated",
        type: "apiKey",
        label: "API endpoint 127.0.0.1:8317",
      });
    }),
  );

  it.effect("reports a rejected and a missing key", () =>
    Effect.gen(function* () {
      const rejected = (yield* check(401)).snapshot;
      assert.strictEqual(rejected.status, "error");
      assert.include(rejected.message, "rejected the API key");
      assert.notInclude(rejected.message, hub.apiKey);

      const missing = yield* check(401, { apiKey: "" });
      assert.include(missing.snapshot.message, "needs an API key");
      assert.strictEqual(missing.requests[0]?.authorization, undefined);
    }),
  );

  it.effect("warns about an endpoint it cannot reach", () =>
    Effect.gen(function* () {
      const { snapshot } = yield* check("unreachable");
      assert.strictEqual(snapshot.status, "warning");
      assert.include(snapshot.message, "127.0.0.1:8317");
    }),
  );

  it.effect("keeps Codex's own verdict when the endpoint has no models list or Codex failed", () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* check(404)).snapshot, ready);

      const failed = { ...ready, status: "error" } as ServerProviderDraft;
      const result = yield* check(200, { snapshot: failed });
      assert.strictEqual(result.snapshot, failed);
      assert.lengthOf(result.requests, 0);
    }),
  );
});

describe("makeCodexApiEndpointCatalog", () => {
  const catalog = JSON.stringify({
    models: [{ slug: "gpt-6.2-sol", supported_reasoning_levels: [] }],
  });
  const openAiList = JSON.stringify({ object: "list", data: [{ id: "gpt-6.2-sol" }] });
  const make = (
    body: string,
    options: { readonly status?: number; readonly url?: string } = {},
  ) => {
    const requests: Array<{ url: string; authorization: string | undefined }> = [];
    const client = HttpClient.make((request, url) => {
      requests.push({ url: url.toString(), authorization: request.headers.authorization });
      return Effect.succeed(
        HttpClientResponse.fromWeb(request, new Response(body, { status: options.status ?? 200 })),
      );
    });
    return makeCodexApiEndpointCatalog(
      withCodexApiEndpoint({}, { ...hub, apiBaseUrl: options.url ?? hub.apiBaseUrl }),
    ).pipe(
      Effect.provideService(HttpClient.HttpClient, client),
      Effect.map((made) => ({ ...made, requests })),
    );
  };
  const catalogArgs = (environment: NodeJS.ProcessEnv) =>
    codexApiEndpointArgs(environment).filter((arg) => arg.includes("model_catalog_url"));

  it.effect("names the catalog an endpoint serves, looking it up once", () =>
    Effect.gen(function* () {
      const { environment, requests } = yield* make(catalog);
      assert.lengthOf(requests, 0);
      yield* environment;
      assert.deepStrictEqual(catalogArgs(yield* environment), [
        "model_providers.ryco_api.model_catalog_url=http://127.0.0.1:8317/v1/models",
      ]);
      assert.deepStrictEqual(requests, [
        {
          url: "http://127.0.0.1:8317/v1/models?client_version=0.180.0",
          authorization: "Bearer sk-hub-key",
        },
      ]);
    }),
  );

  it.effect.each([
    ["an OpenAI list", openAiList, 200],
    ["an empty catalog", '{"models":[]}', 200],
    ["a page that is not JSON", "<html>", 200],
    ["a refusal", catalog, 401],
  ] as const)("leaves Codex its own models for %s", ([, body, status]) =>
    Effect.gen(function* () {
      const { environment, reject } = yield* make(body, { status });
      assert.deepStrictEqual(catalogArgs(yield* environment), []);
      assert.isFalse(yield* reject);
    }),
  );

  it.effect("asks no endpoint whose catalog Codex would refuse", () =>
    Effect.gen(function* () {
      const { environment, requests } = yield* make(catalog, { url: "http://192.168.1.20:8317" });
      assert.deepStrictEqual(catalogArgs(yield* environment), []);
      assert.lengthOf(requests, 0);
    }),
  );

  it.effect("drops a catalog Codex could not read, once", () =>
    Effect.gen(function* () {
      const { environment, reject } = yield* make(catalog, { url: "https://hub.example.test" });
      assert.lengthOf(catalogArgs(yield* environment), 1);
      assert.isTrue(yield* reject);
      assert.deepStrictEqual(catalogArgs(yield* environment), []);
      assert.isFalse(yield* reject);
    }),
  );
});
