import type { BoardCard } from "../../tasks/taskBoard.logic";
import { parseTaskLinkPaste, type LocalTaskView } from "@ryco/client-runtime/state/tasks";
import * as S from "effect/Schema";
import { randomUUID } from "~/lib/utils";
import { columnColor } from "./kanbanColors";
import { boardColumns, type BoardSource } from "./boardModel";

const named = { id: S.String, title: S.String };
// New metadata is optional so existing local boards and their free-form notes survive.
const strings = S.optional(S.Array(S.String));
const Card = S.Struct({
  ...named,
  notes: S.String,
  priority: S.String,
  due: S.String,
  tags: strings,
  links: strings,
  assignees: strings,
});
const Column = S.Struct({ ...named, color: S.optional(S.String), cards: S.Array(Card) });
const Board = S.Struct({ ...named, members: strings, columns: S.Array(Column) });
export const Boards = S.Array(Board);
export type Board = Omit<typeof Board.Type, "columns"> & { readonly columns: readonly Column[] };
export type Column = Omit<typeof Column.Type, "cards"> & {
  readonly done?: boolean;
  readonly cards: readonly Card[];
};
export type Card = typeof Card.Type & {
  readonly task?: LocalTaskView;
  readonly source?: BoardCard;
};

export function newBoard(title: string, id = randomUUID()): Board {
  return {
    id,
    title,
    columns: ["To do", "In progress", "Done"].map((title, index) => ({
      color: columnColor(index),
      done: index === 2,
      id: ["todo", "progress", "done"][index]!,
      title,
      cards: [],
    })),
  };
}

export function cardLink(value: string) {
  const url = URL.parse(value);
  if (!url || url.protocol !== "https:" || url.username || url.password) return null;
  const link = parseTaskLinkPaste(url.href);
  if (!link) return null;
  if (link.kind === "issue" || link.kind === "pr") {
    if (url.hostname !== "github.com") return null;
    return { kind: link.kind, number: link.number, url: url.href, label: "#" + link.number };
  }
  if (
    link.kind === "workItem" &&
    link.provider === "jira" &&
    (url.pathname.includes("/browse/") || url.hostname.endsWith(".atlassian.net"))
  ) {
    return { kind: link.kind, url: url.href, label: link.key };
  }
  return null;
}

export function copyBoard(source: BoardSource): Board {
  const members = [...new Set(source.cards.flatMap((card) => card.assignees))];
  const columns = boardColumns(source, "all", false).map(([name, cards], index) => ({
    id: randomUUID(),
    color: columnColor(index),
    title: name ?? "No status",
    done: /^(done|closed|completed|resolved)$/iu.test(name ?? ""),
    cards: cards.map((card) => ({
      id: randomUUID(),
      title: card.title,
      priority: card.priority ?? "",
      due: card.dueDate ?? "",
      notes: "",
      tags: card.labels,
      assignees: card.assignees,
      links: [card.url, ...card.linkedPullRequests.map((pr) => pr.url)].flatMap((value) => {
        const link = cardLink(value);
        return link ? [link.url] : [];
      }),
    })),
  }));
  return { id: randomUUID(), title: source.viewTitle, members, columns };
}

export function putCard(board: Board, card: Card, columnId: string, before?: string): Board {
  if (!board.columns.some((c) => c.id === columnId) || before === card.id) return board;
  return {
    ...board,
    columns: board.columns.map((column) => {
      const current = column.cards.findIndex((c) => c.id === card.id);
      if (column.id !== columnId && current < 0) return column;
      const cards = column.cards.filter((c) => c.id !== card.id);
      if (column.id === columnId) {
        const position = before === undefined ? current : cards.findIndex((c) => c.id === before);
        cards.splice(position < 0 ? cards.length : position, 0, card);
      }
      return { ...column, cards };
    }),
  };
}
