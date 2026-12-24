import { PencilIcon, PlusIcon } from "lucide-react";
import { useReducedMotionEffective } from "~/hooks/useAppearancePreference";
import { cn } from "~/lib/utils";
import { Button } from "../../ui/button";
import { matchesCard } from "./BoardFilters";
import { KanbanCard } from "./KanbanCard";
import type { KanbanViewProps } from "./KanbanColumns";
import { colors, columnColor } from "./kanbanColors";

/** A dense rendering of the same filtered columns, in the same manual order. */
export function KanbanList({
  board,
  checkout,
  edit,
  filters,
  clearFilters,
  saving,
}: KanbanViewProps) {
  const reduced = useReducedMotionEffective();
  const filtering = Boolean(filters.query.trim() || filters.choice);
  return (
    <div
      role="region"
      aria-label="Kanban list"
      className={cn(
        "min-h-0 flex-1 space-y-4 overflow-auto p-4",
        !reduced && "animate-in fade-in duration-(--app-motion-duration-chip)",
      )}
    >
      {board.columns.map((column, index) => {
        const tone = colors[columnColor(index, column.color)];
        const visible = filtering
          ? column.cards.filter((card) => matchesCard(card, filters))
          : column.cards;
        return (
          <section aria-label={column.title} key={column.id} className="rounded-xl border">
            <header
              className={cn("flex items-center gap-2 rounded-t-xl px-3 py-1 text-sm", tone.wash)}
            >
              <span className={cn("size-2.5 shrink-0 rounded-full", tone.dot)} />
              <h3 className="truncate font-semibold" title={column.title}>
                {column.title}
              </h3>
              <span
                className={cn("rounded-md px-1.5 text-xs font-medium tabular-nums", tone.label)}
              >
                {visible.length}
                {filtering ? "/" + column.cards.length : null}
              </span>
              <Button
                variant="ghost"
                size="icon-xs"
                className="ml-auto text-muted-foreground"
                aria-label={"Edit " + column.title}
                title="Edit column"
                disabled={saving}
                onClick={() => edit({ kind: "column", item: column })}
              >
                <PencilIcon />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={saving}
                onClick={() => edit({ kind: "card", column })}
              >
                <PlusIcon /> Add card
              </Button>
            </header>
            {visible.length ? (
              <ul className="divide-y">
                {visible.map((card) => (
                  <li key={card.id} data-card={card.id}>
                    <KanbanCard
                      card={card}
                      compact
                      checkout={checkout}
                      open={() => edit({ kind: "card", item: card, column })}
                    />
                  </li>
                ))}
              </ul>
            ) : (
              <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
                {filtering ? (
                  <>
                    No matches{" "}
                    <button
                      className="underline underline-offset-2 hover:text-foreground"
                      onClick={clearFilters}
                    >
                      Show all
                    </button>
                  </>
                ) : (
                  "No cards yet"
                )}
              </div>
            )}
          </section>
        );
      })}
      <Button
        variant="ghost"
        className="text-muted-foreground"
        disabled={saving}
        onClick={() => edit({ kind: "column" })}
      >
        <PlusIcon /> Add column
      </Button>
    </div>
  );
}
