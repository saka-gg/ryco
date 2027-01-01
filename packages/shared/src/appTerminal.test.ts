import { describe, expect, it } from "vite-plus/test";

import { appOfTerminal, appTerminalId, isAgentOwnTerminalId } from "./appTerminal.ts";

describe("an app's terminal", () => {
  it("names its app, however it is called", () => {
    for (const name of ["ChatGPT", "ChatGPT: work", "助手 50%", "a-b-1"]) {
      expect(appOfTerminal(appTerminalId(3, name))).toEqual({ number: 3, name });
    }
  });

  it("keeps an id within what a terminal takes", () => {
    for (const name of ["字".repeat(80), "👩‍💻".repeat(40)]) {
      const id = appTerminalId(12, name);
      expect(id.length).toBeLessThanOrEqual(128);
      expect(name.startsWith(appOfTerminal(id)!.name)).toBe(true);
    }
  });

  it("is not an agent's own", () => {
    expect(isAgentOwnTerminalId("agent-2")).toBe(true);
    expect(isAgentOwnTerminalId(appTerminalId(2, "ChatGPT"))).toBe(false);
    for (const id of ["default", "terminal-1", "agent-2", "agent-app-x", "agent-app-1-%E0%A4%A"]) {
      expect(appOfTerminal(id)).toBeNull();
    }
  });
});
