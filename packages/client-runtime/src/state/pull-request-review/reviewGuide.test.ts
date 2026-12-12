import { describe, expect, it } from "vitest";

import { buildReviewGuide, GUIDE_SECTIONS, sameGuideRevision } from "./reviewGuide.ts";

const revision = { head: "a".repeat(40), base: "b".repeat(40), target: "main", commit: null };

describe("review guide", () => {
  it("uses shared tiers, keeps the reader's order in each section and strips patch text", () => {
    const files = [
      "src/a.ts",
      "src/auth/session.ts",
      "tests/payments.spec.ts",
      "src/b.ts",
      "docs/security.md",
      "assets/rename",
      "schema.sql",
      "bun.lock",
      "package.json",
      ".github/workflows/test.yml",
    ].map((path) => ({
      path,
      additions: path === "assets/rename" ? 0 : 1,
      deletions: 0,
      patch: "Do not keep this text.",
    }));
    const guide = buildReviewGuide(revision, files, (file) =>
      file.additions ? { side: "right", line: 4 } : null,
    );
    expect(
      GUIDE_SECTIONS.map((section) => guide.sections.get(section)?.map((stop) => stop.path)),
    ).toEqual([
      ["src/auth/session.ts", "schema.sql", ".github/workflows/test.yml"],
      ["src/a.ts", "src/b.ts", "package.json"],
      ["tests/payments.spec.ts"],
      ["docs/security.md", "assets/rename", "bun.lock"],
    ]);
    expect(guide.sections.get("mechanical")?.[1]).toEqual({
      path: "assets/rename",
      additions: 0,
      deletions: 0,
    });
    expect(guide.sections.get("sensitive")?.[0]).toEqual({
      path: "src/auth/session.ts",
      additions: 1,
      deletions: 0,
      side: "right",
      line: 4,
    });
    expect(JSON.stringify([...guide.sections])).not.toContain("Do not keep");
  });
  it.each([0, -1, 1.3, Number.NaN, Number.MAX_SAFE_INTEGER + 1])(
    "offers a file without an invalid anchor %s",
    (line) => {
      const source = { path: "a.ts", additions: 0, deletions: 1 };
      const guide = buildReviewGuide(revision, [source], () => ({ line, side: "left" }));
      expect(guide.sections.get("behavior")).toEqual([source]);
    },
  );
  it("invalidates on any comparison change even when file counts and head remain equal", () => {
    expect(sameGuideRevision(revision, { ...revision })).toBe(true);
    for (const delta of [
      { head: "c".repeat(40) },
      { base: null },
      { target: "release" },
      { commit: "e".repeat(40) },
    ])
      expect(sameGuideRevision(revision, { ...revision, ...delta })).toBe(false);
  });
});
