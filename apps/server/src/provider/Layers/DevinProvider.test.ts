/**
 * The Devin provider probe against a fake `devin` that answers `--version` and `auth status` and
 * runs `scripts/devin-acp-fixture-agent.ts` for `devin acp`. No live Devin CLI is involved.
 */
import * as path from "node:path";
import * as os from "node:os";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import { DevinSettings } from "@ryco/contracts";

import { checkDevinProviderStatus, DEVIN_SIGN_IN_MESSAGE } from "./DevinProvider.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixtureAgentPath = path.join(__dirname, "../../../scripts/devin-acp-fixture-agent.ts");

async function makeFakeDevin(input: {
  readonly authStatus: { readonly code: number; readonly output: string };
  readonly env?: Record<string, string>;
}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "devin-provider-probe-"));
  const binaryPath = path.join(dir, "devin");
  const envExports = Object.entries(input.env ?? {})
    .map(([key, value]) => `export ${key}=${JSON.stringify(value)}`)
    .join("\n");
  await writeFile(
    binaryPath,
    `#!/bin/sh
${envExports}
case "$1" in
  --version) echo "devin 3000.16.16"; exit 0 ;;
  auth) echo ${JSON.stringify(input.authStatus.output)}; exit ${input.authStatus.code} ;;
  acp) exec bun ${JSON.stringify(fixtureAgentPath)} ;;
esac
exit 2
`,
    "utf8",
  );
  await chmod(binaryPath, 0o755);
  return binaryPath;
}

const settings = (binaryPath: string) =>
  Schema.decodeSync(DevinSettings)({ enabled: true, binaryPath });

it.layer(NodeServices.layer)("checkDevinProviderStatus", (it) => {
  it.effect("is ready with the account's models when the CLI is signed in", () =>
    Effect.gen(function* () {
      const binaryPath = yield* Effect.promise(() =>
        makeFakeDevin({ authStatus: { code: 0, output: "Logged in as dev@example.com" } }),
      );
      const snapshot = yield* checkDevinProviderStatus(settings(binaryPath));
      assert.equal(snapshot.status, "ready");
      assert.equal(snapshot.version, "3000.16.16");
      assert.deepStrictEqual(snapshot.auth, { status: "authenticated" });
      assert.deepStrictEqual(
        snapshot.models.map((model) => model.slug),
        ["default", "swe-1.6", "opus", "sonnet"],
      );
    }),
  );

  it.effect("reports a signed-out CLI without starting a session", () =>
    Effect.gen(function* () {
      const binaryPath = yield* Effect.promise(() =>
        makeFakeDevin({ authStatus: { code: 1, output: "Not logged in" } }),
      );
      const snapshot = yield* checkDevinProviderStatus(settings(binaryPath));
      assert.equal(snapshot.status, "error");
      assert.deepStrictEqual(snapshot.auth, { status: "unauthenticated" });
      assert.equal(snapshot.message, DEVIN_SIGN_IN_MESSAGE);
    }),
  );

  it.effect("reads ACP auth_required as signed out when an API key skips `auth status`", () =>
    Effect.gen(function* () {
      const binaryPath = yield* Effect.promise(() =>
        makeFakeDevin({
          authStatus: { code: 0, output: "Logged in" },
          env: { DEVIN_FIXTURE_SIGNED_OUT: "1" },
        }),
      );
      const snapshot = yield* checkDevinProviderStatus(settings(binaryPath), {
        ...process.env,
        WINDSURF_API_KEY: "test-key",
      });
      assert.equal(snapshot.status, "error");
      assert.deepStrictEqual(snapshot.auth, { status: "unauthenticated" });
    }),
  );

  it.effect("reports a missing CLI", () =>
    Effect.gen(function* () {
      const snapshot = yield* checkDevinProviderStatus(settings("/nonexistent/devin-cli"));
      assert.equal(snapshot.status, "error");
      assert.equal(snapshot.installed, false);
    }),
  );
});
