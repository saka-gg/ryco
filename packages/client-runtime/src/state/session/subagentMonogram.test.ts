import { describe, expect, it } from "vite-plus/test";

import { subagentMonogramInitials } from "./subagentMonogram.ts";

describe("subagentMonogramInitials", () => {
  it("skips a leading task verb and filler words while two words remain", () => {
    expect(subagentMonogramInitials("Trace Ryco worktree flow")).toBe("RW");
    expect(subagentMonogramInitials("Find the bug in the parser")).toBe("BP");
    expect(subagentMonogramInitials("Review composer")).toBe("RC");
  });

  it("drops a workflow scope and keeps numbering", () => {
    expect(subagentMonogramInitials("verify:implementor")).toBe("IM");
    expect(subagentMonogramInitials("Explore 2")).toBe("E2");
    expect(subagentMonogramInitials("codeReviewer")).toBe("CR");
  });

  it("tells one-word names with the same first letter apart", () => {
    expect(subagentMonogramInitials("Links")).toBe("LI");
    expect(subagentMonogramInitials("Layout")).toBe("LA");
  });

  it("falls back to a placeholder for a label without letters", () => {
    expect(subagentMonogramInitials("  ")).toBe("?");
  });
});
