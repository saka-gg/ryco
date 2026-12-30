import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The worker has its own SDK globals and environment per instance, including on Electron.
export const grokBuildWorker = fileURLToPath(
  new URL(
    import.meta.url.endsWith(".ts") ? "./grokBuildWorker.ts" : "./grokBuildWorker.mjs",
    import.meta.url,
  ),
);

export const grokBuildEnvironment = (
  instanceId: string,
  endpoint: string,
  environment: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv => {
  const backend = endpoint.trim() || environment.CURSOR_BACKEND_URL?.trim();
  const home = environment.HOME || environment.USERPROFILE || homedir();
  // Never reuse a browser login for another instance or endpoint.
  const key = createHash("sha256")
    .update(JSON.stringify([instanceId, backend]))
    .digest("hex");
  return {
    ...environment,
    ...(backend ? { CURSOR_BACKEND_URL: backend } : {}),
    RYCO_GROK_BUILD_STORE: resolve(home, ".cursor", "sdk", "ryco", key + ".json"),
    ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
  };
};

export function grokBuildCommand(fullAccess: boolean, textOnly: boolean) {
  return {
    command: process.execPath,
    args: [grokBuildWorker, textOnly ? "text" : fullAccess ? "full" : "restricted"],
  };
}
