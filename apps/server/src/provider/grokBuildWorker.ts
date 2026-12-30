import { Agent, AuthenticationError, Cursor, FileCredentialStore } from "@cursor/sdk";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import { Effect } from "effect";
import { layerStdio } from "effect-acp/agent";
import { sdkCatalog, serveGrokBuild } from "./grokBuildSdk.ts";

const operation = process.argv[2];
const storePath = process.env.RYCO_GROK_BUILD_STORE;
delete process.env.RYCO_GROK_BUILD_STORE;
const explicit = process.env.CURSOR_API_KEY?.trim();
delete process.env.CURSOR_API_KEY;

async function start() {
  if (!storePath && !explicit) throw new Error("Missing Grok Build store.");
  const store = new FileCredentialStore(storePath);
  if (operation === "login") {
    if (!storePath || explicit) throw new Error("Cannot sign in with these settings.");
    await Cursor.auth.login({
      store,
      openBrowser: false,
      apiKeyName: "Ryco Grok Build",
      onLoginUrl: (url) => process.stdout.write(url + "\n"),
    });
    return;
  }
  const credentials = explicit ? undefined : await store.load();
  const apiKey =
    explicit ||
    (credentials?.apiKeyExpiresAtMs && credentials.apiKeyExpiresAtMs <= Date.now()
      ? undefined
      : credentials?.apiKey);
  if (operation === "probe") {
    try {
      const models = apiKey ? await Cursor.models.list({ apiKey }) : [];
      process.stdout.write(
        JSON.stringify({
          status: apiKey ? "ready" : "signed-out",
          catalog: sdkCatalog(models),
          email: credentials?.email,
        }),
      );
    } catch (error) {
      process.stdout.write(
        JSON.stringify({
          status: error instanceof AuthenticationError ? "signed-out" : "unavailable",
          catalog: { models: [] },
        }),
      );
    }
    return;
  }
  if (!apiKey || (operation !== "full" && operation !== "restricted" && operation !== "text"))
    throw new Error("Grok Build requires sign-in.");
  const sdk = serveGrokBuild(
    {
      models: () => Cursor.models.list({ apiKey }),
      create: (options) => Agent.create({ ...options, apiKey }),
      resume: (id, options) => Agent.resume(id, { ...options, apiKey }),
    },
    operation,
  );
  NodeRuntime.runMain(
    sdk.pipe(Effect.provide(layerStdio({})), Effect.scoped, Effect.provide(NodeServices.layer)),
  );
}

void start().catch(() => {
  process.stderr.write("Could not start Grok Build. Check your account and SDK configuration.\n");
  process.exitCode = 1;
});
