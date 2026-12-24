import type { GitHubProjectBoardSnapshot } from "@ryco/contracts";

export type BoardSource = Pick<
  GitHubProjectBoardSnapshot,
  "viewTitle" | "columns" | "cards" | "priorities"
>;
export type Card = GitHubProjectBoardSnapshot["cards"][number];

export { canonicalGitHubProjectViewUrl as canonicalViewUrl } from "@ryco/shared/gitHubProjectView";

export function safeCardUrl(url: string): string | null {
  return /^https:\/\/github\.com\/[a-z\d-]+\/[a-z\d_.-]+\/(?:issues|pull)\/[1-9]\d*$/i.test(url)
    ? url
    : null;
}

/** Missing is not a custom option. Preserve configured order and use input position for ties. */
export function boardColumns(snapshot: BoardSource, filter: string, sort: boolean) {
  const ranks = new Map(snapshot.priorities.map((name, i) => [name, i]));
  const columns = new Map<string | null, Card[]>(snapshot.columns.map((name) => [name, []]));
  for (const card of snapshot.cards) {
    if (
      filter !== "all" &&
      filter !== (card.priority === null ? "missing" : `option:${card.priority}`)
    )
      continue;
    const existing = columns.get(card.status);
    if (existing) existing.push(card);
    else columns.set(card.status, [card]);
  }
  if (sort) {
    const rank = (card: Card) =>
      card.priority === null ? ranks.size + 1 : (ranks.get(card.priority) ?? ranks.size);
    for (const cards of columns.values()) cards.sort((a, b) => rank(a) - rank(b));
  }
  return [...columns];
}
