import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_COMPUTER_INSTRUCTIONS,
  resolveComputerInstructions,
} from "./computerInstructions.ts";

describe("computer instructions", () => {
  const settings = { enabled: true, cua: "", guarded: "" };

  it("sends the built-in text of the session's tools, the user's own, or nothing", () => {
    expect(resolveComputerInstructions(settings, "cua")).toBe(DEFAULT_COMPUTER_INSTRUCTIONS.cua);
    const custom = { ...settings, cua: " Only use Safari. " };
    expect(resolveComputerInstructions(custom, "cua")).toBe("Only use Safari.");
    expect(resolveComputerInstructions(custom, "guarded")).toBe(
      DEFAULT_COMPUTER_INSTRUCTIONS.guarded,
    );
    expect(resolveComputerInstructions({ ...custom, enabled: false }, "cua")).toBeUndefined();
  });

  it("stays short and keeps consent, first tools and the way to the details", () => {
    const { cua, guarded } = DEFAULT_COMPUTER_INSTRUCTIONS;
    expect(cua.length).toBeLessThanOrEqual(650);
    expect(guarded.length).toBeLessThanOrEqual(1_050);
    for (const text of [cua, guarded]) {
      expect(text).toContain("purchases or payments, deletions");
      expect(text).toContain("passwords, Touch ID, system security prompts");
      expect(text).toContain("get around a refusal");
    }
    expect(cua).toContain("list_windows, then get_window_state");
    expect(cua).not.toContain("computer_");
    expect(guarded).toContain("computer_get_state");
    for (const topic of ["workflow", "refusals", "browser"])
      expect(guarded).toContain(`"${topic}"`);
  });
});
