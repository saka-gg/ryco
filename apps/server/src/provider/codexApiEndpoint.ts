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
import { Duration, Effect, Option } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import type { ServerProviderDraft } from "./providerSnapshot.ts";

/** Codex stores this id in every thread the endpoint serves: renaming it orphans those threads. */
export const CODEX_API_ENDPOINT_PROVIDER_ID = "ryco_api";

// Not `RYCO_*`: lightweight text generation strips those (`sideQuestionEnvironment`).
const ENDPOINT_URL_VARIABLE = "CODEX_API_ENDPOINT_URL";
const ENDPOINT_KEY_VARIABLE = "CODEX_API_ENDPOINT_KEY";

const ENDPOINT_CHECK_TIMEOUT = Duration.seconds(5);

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
  return [
    `model_provider=${CODEX_API_ENDPOINT_PROVIDER_ID}`,
    `${provider}.name=${CODEX_API_ENDPOINT_PROVIDER_ID}`,
    `${provider}.base_url=${baseUrl}`,
    `${provider}.wire_api=responses`,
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
