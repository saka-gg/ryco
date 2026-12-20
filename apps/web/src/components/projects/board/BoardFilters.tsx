import { ListFilterIcon, UserRoundIcon, UserRoundXIcon, SearchIcon, XIcon } from "lucide-react";
import { useMemo } from "react";
import { Input } from "../../ui/input";
import type { Board, Card } from "./kanbanModel";
import { BoardSelect } from "./BoardSelect";
import { PriorityIcon } from "./PriorityIcon";
import { labelColor } from "./kanbanColors";

export const noFilters = { query: "", choice: "" };
type Filters = typeof noFilters;

export function matchesCard(card: Card, filters: Filters) {
  const { choice } = filters;
  if (
    choice &&
    !(
      (choice === "unassigned" && !card.assignees?.length) ||
      choice === "priority:" + card.priority ||
      card.tags?.some((tag) => choice === "tag:" + tag) ||
      card.assignees?.some((person) => choice === "person:" + person)
    )
  )
    return false;
  const query = filters.query.trim().toLowerCase();
  return (
    !query ||
    [
      card.title,
      card.notes,
      card.priority,
      card.due,
      ...(card.tags ?? []),
      ...(card.assignees ?? []),
      ...(card.links ?? []),
    ].some((value) => value.toLowerCase().includes(query))
  );
}

export function BoardFilters({
  board,
  filters,
  change,
}: {
  board: Board;
  filters: Filters;
  change: (filters: Filters) => void;
}) {
  const { tags, people, priorities } = useMemo(() => {
    const cards = board.columns.flatMap((column) => column.cards);
    return {
      tags: [...new Set(cards.flatMap((card) => card.tags ?? []))].sort(),
      people: [...new Set(cards.flatMap((card) => card.assignees ?? []))].sort(),
      priorities: [
        ...new Set(cards.flatMap((card) => (card.priority ? [card.priority] : []))),
      ].sort(),
    };
  }, [board]);
  return (
    <div className="flex items-center gap-2">
      <label className="relative min-w-0">
        <SearchIcon
          aria-hidden
          className="pointer-events-none absolute top-2 left-2.5 z-10 size-3.5 text-muted-foreground"
        />
        <Input
          nativeInput
          type="search"
          aria-label="Search cards"
          placeholder="Search cards"
          className="h-8 w-40 pl-8 text-xs"
          value={filters.query}
          onChange={(event) => change({ ...filters, query: event.target.value })}
        />
      </label>
      <BoardSelect
        label="Filter cards"
        className="max-w-40 sm:text-xs"
        value={filters.choice}
        onChange={(choice) => change({ ...filters, choice })}
        options={[{ value: "", label: "All cards", icon: <ListFilterIcon className="size-3.5" /> }]}
        groups={[
          {
            label: "Assignee",
            options: [
              {
                value: "unassigned",
                label: "Unassigned",
                icon: <UserRoundXIcon className="size-3.5" />,
              },
              ...people.map((person) => ({
                value: "person:" + person,
                label: person,
                icon: <UserRoundIcon className="size-3.5" />,
              })),
            ],
          },
          {
            label: "Tag",
            options: tags.map((tag) => ({
              value: "tag:" + tag,
              label: tag,
              icon: (
                <span
                  className={
                    "size-3 shrink-0 rounded-full border border-current " + labelColor(tag)
                  }
                />
              ),
            })),
          },
          {
            label: "Priority",
            options: priorities.map((priority) => ({
              value: "priority:" + priority,
              label: priority,
              icon: <PriorityIcon priority={priority} />,
            })),
          },
        ]}
      />
      {filters.choice || filters.query ? (
        <button
          aria-label="Clear filters"
          className="rounded p-1 hover:bg-muted"
          onClick={() => change(noFilters)}
        >
          <XIcon className="size-4" />
        </button>
      ) : null}
    </div>
  );
}
