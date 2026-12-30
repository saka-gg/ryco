import * as fs from "node:fs";
import * as path from "node:path";

import { claudeScript } from "./scratchClaude.ts";
import { codexScript } from "./scratchCodex.ts";
import type { ScratchNode } from "./scratchNode.ts";
import type { ControlRequests } from "./uiTests.ts";

/**
 * `POST /codex` and `POST /claude` with `{isOn}` set a provider up beside the test agent, or take
 * it away again. What each can do is said in its script.
 */
export function providerRequests(node: ScratchNode): ControlRequests {
  const home = path.dirname(node.database);
  const set = async (
    { id, driver, script }: { id: string; driver: string; script: string },
    body: string,
  ) => {
    const { isOn } = JSON.parse(body) as { isOn: boolean };
    const binaryPath = path.join(home, `scratch-${id}`);
    // Its own, so that nothing of this Mac's sign-ins is read.
    const homePath = path.join(home, `${id}-home`);
    fs.mkdirSync(homePath, { recursive: true });
    fs.writeFileSync(binaryPath, script, { mode: 0o755 });
    const file = path.join(home, "settings.json");
    await node.pause();
    try {
      const settings = JSON.parse(fs.readFileSync(file, "utf8")) as {
        providerInstances: Record<string, unknown>;
      };
      settings.providerInstances[id] = {
        driver,
        enabled: isOn,
        config: isOn ? { binaryPath, homePath } : {},
      };
      fs.writeFileSync(file, JSON.stringify(settings));
    } finally {
      await node.resume();
    }
    return "";
  };
  return {
    "/codex": (body) =>
      set({ id: "codex", driver: "codex", script: codexScript({ answers: true }) }, body),
    "/claude": (body) =>
      set({ id: "claudeAgent", driver: "claudeAgent", script: claudeScript() }, body),
  };
}
