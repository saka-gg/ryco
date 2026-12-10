/**
 * `scripts/pi-rpc-mock.ts` as a `pi` binary for adapter tests: a wrapper script with the mock's
 * environment, and the commands it logged.
 */
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const mockPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../scripts/pi-rpc-mock.ts",
);

export interface MockPi {
  readonly binaryPath: string;
  readonly logPath: string;
  readonly sessionDir: string;
  readonly dir: string;
}

export async function makeMockPi(env: Record<string, string> = {}): Promise<MockPi> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ryco-pi-mock-"));
  const logPath = path.join(dir, "commands.jsonl");
  const sessionDir = path.join(dir, "sessions");
  const exports = Object.entries({
    RYCO_PI_MOCK_LOG: logPath,
    RYCO_PI_MOCK_SESSION_DIR: sessionDir,
    ...env,
  })
    .map(([key, value]) => `export ${key}=${JSON.stringify(value)}`)
    .join("\n");
  const binaryPath = path.join(dir, "pi");
  await writeFile(
    binaryPath,
    `#!/bin/sh\n${exports}\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(mockPath)} "$@"\n`,
    "utf8",
  );
  await chmod(binaryPath, 0o755);
  return { binaryPath, logPath, sessionDir, dir };
}

/** Every record the mock logged: its `_start`, the commands it received, `_registered`. */
export async function loggedCommands(
  mock: MockPi,
): Promise<ReadonlyArray<Record<string, unknown>>> {
  const raw = await readFile(mock.logPath, "utf8").catch(() => "");
  return raw
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}
