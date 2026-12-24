import { describe, expect, it } from "vite-plus/test";
import { boardColumns, canonicalViewUrl, safeCardUrl } from "./boardModel";
import { boardFixture } from "./boardTestFixture";

describe("GitHub board client", () => {
  it("accepts only explicit github.com user and organization views", () => {
    expect(canonicalViewUrl("https://github.com/users/example/projects/3/views/2/")).toBe(
      "https://github.com/users/example/projects/3/views/2",
    );
    for (const bad of [
      "https://github.com/orgs/example/projects/3",
      "https://github.com.evil/orgs/test/projects/1/views/2",
      "https://github.com/orgs/test/projects/1/views/2?token=example",
      "file:///tmp/1",
      "https://github.com/orgs/example/projects/3/views/2147483648",
    ])
      expect(canonicalViewUrl(bad)).toBeNull();
    expect(safeCardUrl("javascript:alert(1)")).toBeNull();
    expect(safeCardUrl("https://github.com/example/sample/pull/42")).toBe(
      "https://github.com/example/sample/pull/42",
    );
  });
  it("keeps configured empty columns, stable source ordering and missing selections distinct", () => {
    const snapshot = boardFixture();
    const source = boardColumns(snapshot, "all", false);
    expect(source.map(([name]) => name)).toEqual(["In review", "Ready", "Done", null]);
    expect(source[0]?.[1].slice(0, 3).map((card) => card.priority)).toEqual([
      "Later",
      "Next",
      null,
    ]);
    const sorted = boardColumns(snapshot, "all", true);
    expect(sorted[0]?.[1][0]?.priority).toBe("Next");
    expect(sorted[0]?.[1].at(-1)?.priority).toBeNull();
    expect(snapshot.cards[0]?.priority).toBe("Later");
    expect(
      boardColumns(snapshot, "missing", false)
        .flatMap(([, cards]) => cards)
        .every((card) => card.priority === null),
    ).toBe(true);
    expect(boardColumns(snapshot, "option:Next", false).flatMap(([, cards]) => cards)).toHaveLength(
      14,
    );
  });
});
