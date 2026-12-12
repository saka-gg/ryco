import { describe, expect, it } from "vite-plus/test";

import { specialistCommands } from "./specialistCommands";

describe("specialist command drafts", () => {
  it("only offers presets with agent control available", () => {
    expect(specialistCommands(false)).toEqual([]);
  });

  it("names the right role and requests one return without opting into permissions", () => {
    const commands = specialistCommands(true);
    expect(commands.map((item) => item.label)).toEqual([
      "/delegate-reviewer",
      "/delegate-qa",
      "/delegate-implementation",
    ]);
    for (const item of commands) {
      if (item.type !== "slash-command") throw new Error("expected a slash command");
      expect(item.draftText).toContain(
        'specialist "' + item.command.slice("delegate-".length) + '"',
      );
      expect(item.draftText).toContain("returnToOrigin");
      expect(item.draftText).not.toContain("full-access");
    }
  });
});
