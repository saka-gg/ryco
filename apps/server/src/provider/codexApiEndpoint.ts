/**
 * A Codex instance that sends its requests to a Responses API endpoint of its own (a CLIProxyAPI
 * hub, a company gateway) instead of using a ChatGPT login.
 *
 * Codex takes an endpoint only as a model provider in its configuration. Ryco defines that provider
 * on the command line of every Codex process it starts, so the user's `config.toml` is neither
 * needed nor changed. The endpoint travels in the instance's process environment
 * (`resolveCodexInstanceLayout` puts it there), which every place that starts Codex already has:
 * they pass `codexApiEndpointArgs(environment)`, and whatever compares or fingerprints that
 * environment notices a changed endpoint.
 *
 * The key stays in the environment of Codex itself: out of the arguments, which other users of the
 * machine can read, and out of the commands the agent runs.
 *
 * @module codexApiEndpoint
 */
import type { CodexSettings } from "@ryco/contracts";
import { normalizeHubBaseUrl } from "@ryco/shared/cliProxyHubUrl";
import { isLoopbackHostname } from "@ryco/shared/loopbackHost";
import { Duration, Effect, Option, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import type { ServerProviderDraft } from "./providerSnapshot.ts";

/** Codex stores this id in every thread the endpoint serves: renaming it orphans those threads. */
export const CODEX_API_ENDPOINT_PROVIDER_ID = "ryco_api";

// Not `RYCO_*`: lightweight text generation strips those (`sideQuestionEnvironment`).
const ENDPOINT_URL_VARIABLE = "CODEX_API_ENDPOINT_URL";
const ENDPOINT_KEY_VARIABLE = "CODEX_API_ENDPOINT_KEY";
const ENDPOINT_CATALOG_VARIABLE = "CODEX_API_ENDPOINT_CATALOG_URL";

const ENDPOINT_CHECK_TIMEOUT = Duration.seconds(5);
/** A session start waits for this lookup, so it gives up sooner than the check. */
const CATALOG_LOOKUP_TIMEOUT = Duration.seconds(3);
const CATALOG_LOOKUP_TTL = Duration.minutes(1);
/** Any Codex version: a hub answers in Codex's own format when the parameter is there. */
const CATALOG_CLIENT_VERSION = "0.180.0";

/**
 * What an argument may hold on every platform: Windows starts Codex through a shell, where `&`,
 * `|`, `^` and `%` have a meaning of their own.
 */
const SHELL_SAFE_URL = /^[\w\-.~:/[\]]+$/;

type CodexApiEndpointSettings = Pick<CodexSettings, "apiBaseUrl" | "apiKey">;

/**
 * The base URL Codex appends `/responses` to, `undefined` when the instance has none, or `null` when
 * the setting is unusable. An address without a path gets `/v1`, so the hub address Claude uses
 * works here too.
 */
export function codexApiBaseUrl(
  settings: Pick<CodexSettings, "apiBaseUrl">,
): string | null | undefined {
  const raw = settings.apiBaseUrl.trim();
  if (raw.length === 0) return undefined;
  const base = normalizeHubBaseUrl(raw);
  // `normalizeHubBaseUrl` drops a query or fragment; one that was entered must not vanish unnoticed.
  if (base === null || /[?#]/.test(raw) || !SHELL_SAFE_URL.test(base)) return null;
  return new URL(base).pathname === "/" ? `${base}/v1` : base;
}

/**
 * `environment` with the instance's endpoint, or without any: a Ryco server that itself runs in
 * another instance's Codex shell inherits that instance's variables.
 */
export function withCodexApiEndpoint(
  environment: NodeJS.ProcessEnv,
  settings: CodexApiEndpointSettings,
): NodeJS.ProcessEnv {
  const {
    [ENDPOINT_URL_VARIABLE]: _inheritedUrl,
    [ENDPOINT_KEY_VARIABLE]: _inheritedKey,
    [ENDPOINT_CATALOG_VARIABLE]: _inheritedCatalog,
    ...next
  } = environment;
  const baseUrl = codexApiBaseUrl(settings);
  if (!baseUrl) return next;
  const key = settings.apiKey.trim();
  return {
    ...next,
    [ENDPOINT_URL_VARIABLE]: baseUrl,
    ...(key.length > 0 ? { [ENDPOINT_KEY_VARIABLE]: key } : {}),
  };
}

/** Whether Codex processes with this environment use an endpoint of their own. */
export const hasCodexApiEndpoint = (environment: NodeJS.ProcessEnv | undefined): boolean =>
  Boolean(environment?.[ENDPOINT_URL_VARIABLE]);

/**
 * `--config` arguments that select the endpoint, empty without one. The values are bare: Codex reads
 * what is not TOML as a string, and quotes would not survive the Windows shell.
 */
export function codexApiEndpointArgs(environment: NodeJS.ProcessEnv | undefined): string[] {
  const baseUrl = environment?.[ENDPOINT_URL_VARIABLE];
  if (!baseUrl) return [];
  const provider = `model_providers.${CODEX_API_ENDPOINT_PROVIDER_ID}`;
  const catalogUrl = environment[ENDPOINT_CATALOG_VARIABLE];
  return [
    `model_provider=${CODEX_API_ENDPOINT_PROVIDER_ID}`,
    `${provider}.name=${CODEX_API_ENDPOINT_PROVIDER_ID}`,
    `${provider}.base_url=${baseUrl}`,
    `${provider}.wire_api=responses`,
    ...(catalogUrl ? [`${provider}.model_catalog_url=${catalogUrl}`] : []),
    ...(environment[ENDPOINT_KEY_VARIABLE]
      ? [
          `${provider}.env_key=${ENDPOINT_KEY_VARIABLE}`,
          // Blank in the commands the agent runs, and so in the shell snapshots Codex writes to its
          // home. One entry of a table: the user's own shell environment policy stays in force.
          `shell_environment_policy.set.${ENDPOINT_KEY_VARIABLE}=`,
        ]
      : []),
  ].flatMap((config) => ["--config", config]);
}

/** The arguments of a `codex app-server` with this environment. */
export const codexAppServerArgs = (environment: NodeJS.ProcessEnv | undefined): string[] => [
  "app-server",
  ...codexApiEndpointArgs(environment),
];

/** What makes a models answer Codex's catalog rather than OpenAI's `{ data: [...] }` list. */
const CodexModelCatalog = Schema.fromJsonString(
  Schema.Struct({
    models: Schema.NonEmptyArray(
      Schema.Struct({
        slug: Schema.String,
        supported_reasoning_levels: Schema.Array(Schema.Unknown),
      }),
    ),
  }),
);

/** Codex takes a catalog from `https://`, or from this machine; any other URL leaves it none. */
const canServeCatalog = (baseUrl: string): boolean => {
  const { protocol, hostname } = new URL(baseUrl);
  return protocol === "https:" || isLoopbackHostname(hostname);
};

export interface CodexApiEndpointCatalog {
  /** The environment a Codex process starts with, read just before each start. */
  readonly environment: Effect.Effect<NodeJS.ProcessEnv>;
  /**
   * Stops using the catalog for as long as the instance lives, when it was in use: Codex could not
   * read it and offers no models. Answers whether it was.
   */
  readonly reject: Effect.Effect<boolean>;
}

/**
 * The model catalog of the instance's endpoint. Codex looks for one itself only since 0.174, only
 * over `https://` and only up to 1 MiB, which a hub with several providers exceeds; without it, it
 * offers its built-in models, which lack what a hub adds, such as the Ultrafast speed. Named explicitly, it replaces the built-in models even when it cannot be
 * read, so it is named only after the endpoint has answered with one.
 */
export const makeCodexApiEndpointCatalog = Effect.fn("makeCodexApiEndpointCatalog")(function* (
  environment: NodeJS.ProcessEnv,
): Effect.fn.Return<CodexApiEndpointCatalog, never, HttpClient.HttpClient> {
  const baseUrl = environment[ENDPOINT_URL_VARIABLE];
  if (!baseUrl || !canServeCatalog(baseUrl)) {
    return { environment: Effect.succeed(environment), reject: Effect.succeed(false) };
  }
  const client = yield* HttpClient.HttpClient;
  const key = environment[ENDPOINT_KEY_VARIABLE];
  const catalogUrl = `${baseUrl}/models`;
  const request = HttpClientRequest.get(catalogUrl).pipe(
    HttpClientRequest.setUrlParam("client_version", CATALOG_CLIENT_VERSION),
  );
  let rejected = false;
  const lookup = yield* client
    .execute(key ? HttpClientRequest.bearerToken(request, key) : request)
    .pipe(
      Effect.flatMap((response) => (response.status === 200 ? response.text : Effect.succeed(""))),
      Effect.flatMap(Schema.decodeEffect(CodexModelCatalog)),
      Effect.scoped,
      Effect.timeout(CATALOG_LOOKUP_TIMEOUT),
      Effect.as(true),
      Effect.orElseSucceed(() => false),
      Effect.cachedWithTTL(CATALOG_LOOKUP_TTL),
    );
  const usable = Effect.suspend(() => (rejected ? Effect.succeed(false) : lookup));
  return {
    environment: usable.pipe(
      Effect.map((found) =>
        found ? { ...environment, [ENDPOINT_CATALOG_VARIABLE]: catalogUrl } : environment,
      ),
    ),
    reject: usable.pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          rejected = true;
        }),
      ),
    ),
  };
});

/**
 * A ready snapshot, checked against the endpoint. Codex itself reports such an instance ready
 * without contacting the endpoint, so a wrong key or address would show only as a failed turn. An
 * endpoint that answers without a models list is left as Codex reported it.
 */
export const checkCodexApiEndpoint = Effect.fn("checkCodexApiEndpoint")(function* (
  snapshot: ServerProviderDraft,
  environment: NodeJS.ProcessEnv,
): Effect.fn.Return<ServerProviderDraft, never, HttpClient.HttpClient> {
  const baseUrl = environment[ENDPOINT_URL_VARIABLE];
  if (!baseUrl || snapshot.status !== "ready") return snapshot;
  const key = environment[ENDPOINT_KEY_VARIABLE];
  const { host } = new URL(baseUrl);
  const client = yield* HttpClient.HttpClient;
  const request = HttpClientRequest.get(`${baseUrl}/models`);
  const status = yield* client
    .execute(key ? HttpClientRequest.bearerToken(request, key) : request)
    .pipe(
      Effect.map((response) => response.status),
      Effect.scoped,
      Effect.timeoutOption(ENDPOINT_CHECK_TIMEOUT),
      Effect.catch(() => Effect.succeed(Option.none<number>())),
    );
  if (Option.isNone(status)) {
    return {
      ...snapshot,
      status: "warning",
      message: `Could not reach the API endpoint at ${host}. Check that it is running and that this node can reach it, then refresh.`,
    };
  }
  if (status.value === 401 || status.value === 403) {
    return {
      ...snapshot,
      status: "error",
      message: key
        ? `The API endpoint at ${host} rejected the API key (HTTP ${status.value}). For CLIProxyAPI, use a key from its api-keys list, not the management key.`
        : `The API endpoint at ${host} needs an API key (HTTP ${status.value}).`,
    };
  }
  if (!key || status.value < 200 || status.value >= 300) return snapshot;
  return {
    ...snapshot,
    auth: { status: "authenticated", type: "apiKey", label: `API endpoint ${host}` },
  };
});
