import { describe, it, expect } from "vite-plus/test";
import { cardLink, copyBoard, putCard } from "./kanbanModel";
import { boardFixture } from "./boardTestFixture";

describe("local Kanban", () => {
  it("copies independent cards, empty columns and unassigned items", () => {
    const source = boardFixture();
    const copy = copyBoard(source);
    expect(copy.columns.map((c) => c.title)).toEqual([...source.columns, "No status"]);
    expect(copy.columns.flatMap((c) => c.cards)).toHaveLength(42);
    const first = copy.columns[0]!.cards[0]!;
    expect(first.id).not.toEqual(source.cards[0]!.id);
    expect(first.links).toEqual([
      source.cards[0]!.url,
      "https://github.com/example/sample/pull/88",
    ]);
    expect(first.tags).toEqual(["quality"]);
    expect(first.assignees).toEqual(["octo-demo"]);
    expect(copy.members).toEqual(["octo-demo"]);
    expect(first.due).toBe("2026-03-31");
  });
  it("classifies safe links and rejects credentials, arbitrary sites and schemes", () => {
    expect(cardLink("https://team.atlassian.net/browse/TEAM-42")).toMatchObject({
      kind: "workItem",
      label: "TEAM-42",
    });
    expect(cardLink("https://github.com/example/api/pull/7")).toMatchObject({
      kind: "pr",
      label: "#7",
    });
    for (const value of [
      "https://foo@github.com/org/repo/issues/1",
      "https://github.com.example.com/org/repo/issues/2",
      "file:///tmp/x",
      "javascript:alert(1)",
      "https://example.com/",
      "http://team.example.com/browse/TEAM-42",
    ])
      expect(cardLink(value)).toBeNull();
  });
  it("moves and reorders without duplicating cards or changing the original", () => {
    const board = copyBoard(boardFixture());
    const [a, b] = board.columns;
    const first = a!.cards[0]!;
    const moved = putCard(board, first, b!.id, b!.cards[0]!.id);
    expect(moved.columns[1]!.cards[0]).toBe(first);
    expect(moved.columns[0]!.cards).not.toContain(first);
    expect(a!.cards[0]).toBe(first);
    const reordered = putCard(moved, first, b!.id, "");
    expect(reordered.columns[1]!.cards.at(-1)).toBe(first);
    expect(reordered.columns.flatMap((c) => c.cards)).toHaveLength(42);
  });
});
