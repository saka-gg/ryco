import { assert, describe, it } from "@effect/vitest";
import type { ServerSettings } from "@ryco/contracts";
import { Effect, Redacted } from "effect";

import {
  redactSessionMcpSecrets,
  sessionMcpSecretValues,
  sessionMcpServers,
} from "./providerSessionTools.ts";
import { SecretResolutionError } from "../secrets/SecretProvider.ts";
import { type EnvironmentReader, resolveSessionAgentTools } from "./sessionAgentTools.ts";

const settings: Pick<ServerSettings, "mcpServers" | "disabledSkills" | "projectAgentTools"> = {
  mcpServers: {
    docs: {
      enabled: true,
      transport: {
        type: "http",
        url: "https://mcp.example/docs",
        headers: [{ name: "Authorization", value: "Bearer ${DOCS_TOKEN}", sensitive: false }],
      },
    },
    files: {
      enabled: true,
      transport: {
        type: "stdio",
        command: "npx",
        args: ["-y", "files-server", "${WORKDIR:-/tmp}"],
        env: [{ name: "FILES_KEY", value: "stored-files-secret", sensitive: true }],
      },
    },
    tracker: {
      enabled: true,
      transport: {
        type: "stdio",
        command: "tracker-mcp",
        args: [],
        env: [{ name: "TRACKER_TOKEN", value: "${TRACKER_TOKEN}", sensitive: false }],
      },
    },
  },
  disabledSkills: ["deploy"],
  projectAgentTools: {},
};

const environment =
  (values: Record<string, string>): EnvironmentReader =>
  (names) =>
    Effect.succeed(Object.fromEntries(names.map((name) => [name, values[name]])));

describe("resolveSessionAgentTools", () => {
  it.effect(
    "fills references, leaves out servers missing a variable, and keeps values redacted",
    () =>
      Effect.gen(function* () {
        const resolved = yield* resolveSessionAgentTools({
          settings,
          projectId: undefined,
          toolOverrides: undefined,
          driver: "claudeAgent",
          readEnvironment: environment({ DOCS_TOKEN: "docs-token-value" }),
        });
        assert.deepEqual(resolved.missing, [{ server: "tracker", variables: ["TRACKER_TOKEN"] }]);
        assert.deepEqual(
          resolved.tools?.mcpServers.map((server) => server.name),
          ["docs", "files"],
        );
        assert.deepEqual(resolved.tools?.disabledSkills, ["deploy"]);
        const revealed = sessionMcpServers(resolved.tools);
        assert.deepEqual(revealed[0], {
          name: "docs",
          type: "http",
          url: "https://mcp.example/docs",
          headers: { Authorization: "Bearer docs-token-value" },
        });
        assert.deepEqual(revealed[1], {
          name: "files",
          type: "stdio",
          command: "npx",
          args: ["-y", "files-server", "/tmp"],
          env: { FILES_KEY: "stored-files-secret" },
        });
        // Neither the start input's logged form nor its key carries a value.
        assert.notInclude(String(resolved.tools?.mcpServers[1]?.transport), "stored-files-secret");
        const transport = resolved.tools?.mcpServers[1]?.transport;
        assert.isTrue(transport?.type === "stdio" && Redacted.isRedacted(transport.env.FILES_KEY));
        assert.notInclude(resolved.key, "stored-files-secret");
        assert.notInclude(resolved.key, "docs-token-value");
      }),
  );

  it.effect("changes the key when a variable's value changes", () =>
    Effect.gen(function* () {
      const resolve = (token: string) =>
        resolveSessionAgentTools({
          settings,
          projectId: undefined,
          toolOverrides: undefined,
          driver: "codex",
          readEnvironment: environment({ DOCS_TOKEN: token, TRACKER_TOKEN: "t" }),
        });
      const first = yield* resolve("one");
      const same = yield* resolve("one");
      const rotated = yield* resolve("two");
      assert.equal(first.key, same.key);
      assert.notEqual(first.key, rotated.key);
    }),
  );

  it.effect("gives a driver without per-session scope nothing, and reads no variable", () =>
    Effect.gen(function* () {
      let read = false;
      const resolved = yield* resolveSessionAgentTools({
        settings,
        projectId: undefined,
        toolOverrides: undefined,
        driver: "opencode",
        readEnvironment: () => {
          read = true;
          return Effect.succeed({});
        },
      });
      assert.isUndefined(resolved.tools);
      assert.equal(resolved.key, "");
      assert.isFalse(read);
    }),
  );

  it.effect("reads secret references through the resolver and never expands them", () =>
    Effect.gen(function* () {
      const referenced: Pick<
        ServerSettings,
        "mcpServers" | "disabledSkills" | "projectAgentTools"
      > = {
        mcpServers: {
          vault: {
            enabled: true,
            transport: {
              type: "stdio",
              command: "vault-mcp",
              args: [],
              env: [
                { name: "VAULT_TOKEN", value: "op://Work/Vault/token", sensitive: true },
                { name: "VAULT_ADDR", value: "${VAULT_ADDR}", sensitive: false },
              ],
            },
          },
          locked: {
            enabled: true,
            transport: {
              type: "http",
              url: "https://mcp.example/locked",
              headers: [
                { name: "Authorization", value: "keychain://ryco/locked", sensitive: false },
              ],
            },
          },
        },
        disabledSkills: [],
        projectAgentTools: {},
      };
      const read: string[] = [];
      const resolved = yield* resolveSessionAgentTools({
        settings: referenced,
        projectId: undefined,
        toolOverrides: undefined,
        driver: "claudeAgent",
        readEnvironment: environment({ VAULT_ADDR: "https://vault.example" }),
        readSecret: (reference) => {
          read.push(reference);
          return reference.startsWith("op://")
            ? Effect.succeed("vault-secret-${NOT_EXPANDED}")
            : Effect.fail(
                new SecretResolutionError({
                  provider: "keychain",
                  reference,
                  state: "notFound",
                  message: "no such item",
                }),
              );
        },
      });
      assert.deepEqual(read, ["keychain://ryco/locked", "op://Work/Vault/token"]);
      // A server whose secret cannot be read is left out, by variable name.
      assert.deepEqual(resolved.missing, [{ server: "locked", variables: ["Authorization"] }]);
      assert.deepEqual(sessionMcpServers(resolved.tools), [
        {
          name: "vault",
          type: "stdio",
          command: "vault-mcp",
          args: [],
          env: { VAULT_TOKEN: "vault-secret-${NOT_EXPANDED}", VAULT_ADDR: "https://vault.example" },
        },
      ]);
      const transport = resolved.tools?.mcpServers[0]?.transport;
      assert.isTrue(transport?.type === "stdio" && Redacted.isRedacted(transport.env.VAULT_TOKEN));
      assert.notInclude(resolved.key, "vault-secret");

      // Without a resolver, a referencing server is left out rather than sent the reference.
      const unresolved = yield* resolveSessionAgentTools({
        settings: referenced,
        projectId: undefined,
        toolOverrides: undefined,
        driver: "claudeAgent",
        readEnvironment: environment({ VAULT_ADDR: "https://vault.example" }),
      });
      assert.isUndefined(unresolved.tools);
      assert.deepEqual(
        unresolved.missing.map((entry) => entry.server),
        ["locked", "vault"],
      );
    }),
  );

  it.effect("gives ACP drivers servers but no skill switches", () =>
    Effect.gen(function* () {
      const resolved = yield* resolveSessionAgentTools({
        settings,
        projectId: undefined,
        toolOverrides: { mcpServers: { docs: false, tracker: false } },
        driver: "cursor",
        readEnvironment: environment({}),
      });
      assert.deepEqual(resolved.tools?.disabledSkills, []);
      assert.deepEqual(
        resolved.tools?.mcpServers.map((server) => server.name),
        ["files"],
      );
    }),
  );
});

describe("redactSessionMcpSecrets", () => {
  it("scrubs ACP server variables and raw lines", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const resolved = yield* resolveSessionAgentTools({
          settings,
          projectId: undefined,
          toolOverrides: undefined,
          driver: "cursor",
          readEnvironment: environment({
            DOCS_TOKEN: "docs-token-value",
            TRACKER_TOKEN: "tracker-token",
          }),
        });
        const secrets = sessionMcpSecretValues(resolved.tools);
        const logged = redactSessionMcpSecrets(
          {
            method: "session/new",
            request: {
              mcpServers: [
                {
                  name: "files",
                  command: "npx",
                  args: [],
                  env: [{ name: "FILES_KEY", value: "x" }],
                },
              ],
            },
            raw: '{"headers":[{"value":"Bearer docs-token-value"}]}',
          },
          secrets,
        );
        const text = JSON.stringify(logged);
        assert.notInclude(text, "docs-token-value");
        assert.include(text, "[REDACTED]");
        assert.notInclude(text, '"value":"x"');
      }),
    ));
});
