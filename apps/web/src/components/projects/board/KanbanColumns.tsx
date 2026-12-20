import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
} from "@dnd-kit/core";
import { useCombinedRefs } from "@dnd-kit/utilities";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CornerDownLeftIcon,
  PencilIcon,
  PlusIcon,
} from "lucide-react";
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { ProjectCheckoutOption } from "~/projectCheckouts.logic";
import { useReducedMotionEffective } from "~/hooks/useAppearancePreference";
import { cn, randomUUID } from "~/lib/utils";
import { Button } from "../../ui/button";
import { matchesCard, type noFilters } from "./BoardFilters";
import { KanbanCard } from "./KanbanCard";
import type { Edit } from "./KanbanEditor";
import { colors, columnColor } from "./kanbanColors";
import { putCard, type Board, type Card, type Column } from "./kanbanModel";

export type KanbanViewProps = {
  checkout: ProjectCheckoutOption;
  saving?: boolean;
  board: Board;
  filters: typeof noFilters;
  edit: (edit: Edit) => void;
  clearFilters: () => void;
};

type Props = KanbanViewProps & { update: (next: Board) => Promise<boolean> };

// A target is the gap before a visible card, or the end of the column. Using
// measured rects keeps the marker still as the pointer crosses the gap itself.
const insertionPoint: CollisionDetection = ({
  pointerCoordinates,
  droppableContainers,
  droppableRects,
}) => {
  if (!pointerCoordinates) return [];
  const { x, y } = pointerCoordinates;
  for (const container of droppableContainers) {
    const visible: readonly Card[] | undefined = container.data.current?.visible;
    if (!visible) continue;
    const rect = droppableRects.get(container.id);
    if (!rect || x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) continue;
    const before = visible.find(({ id }) => {
      const card = droppableRects.get(id);
      return card && y < card.top + card.height / 2;
    });
    return [{ id: before?.id ?? container.id }];
  }
  return [];
};

export function KanbanColumns(props: Props) {
  const { board, edit, update } = props;
  const [dragging, setDragging] = useState<Card | null>(null);
  const [announcement, announce] = useState("");
  const reduced = useReducedMotionEffective();
  const root = useRef<HTMLDivElement>(null);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 6 } }),
  );
  async function move(card: Card, column: Column, before: string, keyboard = false) {
    const next = putCard(board, card, column.id, before);
    if (props.saving || next === board || !(await update(next))) return;
    const cards = next.columns.find((c) => c.id === column.id)?.cards ?? [];
    announce(
      `${card.title} moved to ${column.title}, position ${cards.indexOf(card) + 1} of ${cards.length}.`,
    );
    if (keyboard) {
      requestAnimationFrame(() => {
        const button = root.current?.querySelector<HTMLButtonElement>(
          `[data-card="${CSS.escape(card.id)}"] button`,
        );
        button?.focus({ preventScroll: true });
        button?.scrollIntoView({ block: "nearest", inline: "nearest" });
      });
    }
  }
  return (
    <DndContext
      sensors={sensors}
      accessibility={{
        announcements: {
          onDragStart: ({ active }) => `Picked up ${active.data.current?.card?.title}.`,
          onDragOver: ({ over }) => (over ? `Over ${over.data.current?.columnTitle}.` : undefined),
          onDragEnd: () => undefined,
          onDragCancel: () => "Move cancelled.",
        },
      }}
      collisionDetection={insertionPoint}
      onDragStart={({ active }) => setDragging(active.data.current?.card ?? null)}
      onDragCancel={() => setDragging(null)}
      onDragEnd={({ over }) => {
        setDragging(null);
        const column = board.columns.find((c) => c.id === over?.data.current?.columnId);
        if (dragging && over && column)
          void move(dragging, column, over.id === column.id ? "" : String(over.id));
      }}
    >
      <div
        ref={root}
        role="region"
        aria-label="Kanban columns"
        className={cn(
          "flex min-h-0 flex-1 items-stretch gap-3 overflow-auto p-4",
          !reduced &&
            "animate-in fade-in slide-in-from-bottom-1 duration-(--app-motion-duration-pop)",
        )}
      >
        <span className="sr-only" role="status">
          {announcement}
        </span>
        {board.columns.map((column, index) => (
          <Lane {...props} key={column.id} column={column} index={index} move={move} />
        ))}
        <Button
          variant="ghost"
          className="mt-1 shrink-0 self-start border-dashed border-border px-3 text-muted-foreground"
          disabled={props.saving}
          onClick={() => edit({ kind: "column" })}
        >
          <PlusIcon />
          Add column
        </Button>
      </div>
      <DragOverlay dropAnimation={reduced ? null : { duration: 160, easing: "ease-out" }}>
        {dragging ? (
          <div inert className={cn("rounded-lg shadow-xl", !reduced && "rotate-1 scale-[1.02]")}>
            <KanbanCard checkout={props.checkout} card={dragging} open={() => {}} />
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

function Lane({
  board,
  saving,
  checkout,
  column,
  index,
  filters,
  clearFilters,
  update,
  edit,
  move,
}: Props & {
  column: Column;
  index: number;
  move: (card: Card, column: Column, before: string, keyboard: boolean) => void;
}) {
  const filtering = Boolean(filters.choice || filters.query.trim());
  const visible = useMemo(
    () => (filtering ? column.cards.filter((card) => matchesCard(card, filters)) : column.cards),
    [column.cards, filters, filtering],
  );
  const tone = colors[columnColor(index, column.color)];
  const { setNodeRef, over, isOver, active } = useDroppable({
    id: column.id,
    data: { columnId: column.id, columnTitle: column.title, visible },
  });
  const target = over?.data.current?.columnId === column.id;
  const list = useRef<HTMLDivElement>(null);
  const [adding, setAdding] = useState(false);
  function moveColumn(delta: number) {
    const columns = [...board.columns];
    columns.splice(index, 1);
    columns.splice(index + delta, 0, column);
    void update({ ...board, columns });
  }
  function moveByKey(event: KeyboardEvent, card: Card, position: number) {
    if (saving || !event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const { key } = event;
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (key === "ArrowLeft" || key === "ArrowRight") {
      const destination = board.columns[index + (key === "ArrowLeft" ? -1 : 1)];
      if (destination) move(card, destination, "", true);
    } else if (key === "ArrowUp" ? position > 0 : position < visible.length - 1) {
      move(card, column, visible[position + (key === "ArrowUp" ? -1 : 2)]?.id ?? "", true);
    }
  }
  return (
    <section
      ref={setNodeRef}
      aria-label={column.title}
      className={cn(
        "group/column flex min-h-48 w-68 max-w-sm shrink-0 grow flex-col rounded-xl border p-2 transition-shadow duration-(--app-motion-duration-chip)",
        tone.wash,
        target && "ring-2 ring-primary/50",
      )}
    >
      <header className="flex items-center gap-1 px-1 pb-1 text-sm">
        <span className={"mr-1 size-2.5 shrink-0 rounded-full " + tone.dot} />
        <h3 className="min-w-0 truncate font-semibold" title={column.title}>
          {column.title}
        </h3>
        <span className={"ml-1 rounded-md px-1.5 text-xs font-medium tabular-nums " + tone.label}>
          {visible.length}
          {filtering ? "/" + column.cards.length : null}
        </span>
        <div className="ml-auto flex text-muted-foreground transition-opacity duration-(--app-motion-duration-chip) pointer-fine:opacity-0 group-focus-within/column:opacity-100 group-hover/column:opacity-100">
          {[-1, 1].map((delta) => (
            <Button
              key={delta}
              variant="ghost"
              size="icon-xs"
              disabled={saving || !board.columns[index + delta]}
              aria-label={delta < 0 ? "Move column left" : "Move column right"}
              title={delta < 0 ? "Move column left" : "Move column right"}
              onClick={() => moveColumn(delta)}
            >
              {delta < 0 ? <ArrowLeftIcon /> : <ArrowRightIcon />}
            </Button>
          ))}
        </div>
        <Button
          variant="ghost"
          size="icon-xs"
          className="text-muted-foreground"
          disabled={saving}
          aria-label={"Edit " + column.title}
          title="Edit column"
          onClick={() => edit({ kind: "column", item: column })}
        >
          <PencilIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={saving}
          aria-label="Add card"
          title="Add card with details"
          onClick={() => edit({ kind: "card", column })}
        >
          <PlusIcon />
        </Button>
      </header>
      <div ref={list} className="-mx-1 min-h-0 overflow-y-auto px-1 py-1.5">
        {visible.map((card, position) => (
          <MovableCard
            key={card.id}
            checkout={checkout}
            saving={!!saving}
            card={card}
            column={column}
            open={() => edit({ kind: "card", item: card, column })}
            onKeyDown={(event) => moveByKey(event, card, position)}
          />
        ))}
        {visible.length ? (
          <div className="relative">{isOver ? <InsertionLine /> : null}</div>
        ) : active ? (
          <div
            className={cn(
              "mb-2 flex min-h-24 items-center justify-center rounded-lg border border-dashed px-3 text-xs text-muted-foreground",
              target && "border-primary/50 bg-primary/5 text-foreground",
            )}
          >
            Drop card here
          </div>
        ) : filtering ? (
          <div className="mb-2 flex min-h-14 items-center justify-center gap-2 text-xs text-muted-foreground">
            No matches
            <button
              type="button"
              className="underline underline-offset-2 hover:text-foreground"
              onClick={clearFilters}
            >
              Show all
            </button>
          </div>
        ) : (
          <span className="sr-only">No cards yet</span>
        )}
      </div>
      <form
        className={cn(
          "flex shrink-0 items-center gap-1 rounded-lg border border-transparent px-2 text-muted-foreground transition-colors duration-(--app-motion-duration-chip) focus-within:border-input focus-within:bg-background focus-within:text-foreground hover:bg-background/70",
          !visible.length &&
            "border-dashed border-border bg-background/50 focus-within:border-solid",
        )}
        onSubmit={async (event) => {
          event.preventDefault();
          const input = event.currentTarget.querySelector("input");
          const title = input?.value.trim();
          if (!input || !title || adding || saving) return;
          const form = event.currentTarget;
          const card = { id: randomUUID(), title, notes: "", priority: "", due: "" };
          setAdding(true);
          const created = await update(putCard(board, card, column.id));
          setAdding(false);
          if (!created || !input.isConnected) return;
          if (filtering) clearFilters();
          input.value = "";
          if (form.contains(document.activeElement)) input.focus();
          requestAnimationFrame(() => {
            if (list.current) list.current.scrollTop = list.current.scrollHeight;
          });
        }}
      >
        <PlusIcon className="size-4 shrink-0" />
        <input
          readOnly={adding}
          aria-label={"Quick add to " + column.title}
          className="peer h-9 min-w-0 flex-1 px-1 text-sm outline-none placeholder:text-muted-foreground"
          placeholder="Quick add a card"
          autoComplete="off"
          onKeyDown={(event) => {
            if (!adding && event.key === "Escape" && !event.nativeEvent.isComposing) {
              event.stopPropagation();
              event.currentTarget.value = "";
              event.currentTarget.blur();
            }
          }}
        />
        <Button
          type="submit"
          size="icon-xs"
          disabled={adding || saving}
          aria-label="Create card"
          title="Create card (Enter)"
          className="peer-placeholder-shown:invisible"
        >
          <CornerDownLeftIcon />
        </Button>
      </form>
    </section>
  );
}

function InsertionLine() {
  return (
    <div
      aria-hidden
      data-slot="insert-line"
      className="pointer-events-none absolute -top-1.5 inset-x-0 z-10 h-0.5 rounded-full bg-primary before:absolute before:-top-0.5 before:size-1.5 before:rounded-full before:bg-primary"
    />
  );
}

function MovableCard({
  saving,
  checkout,
  card,
  column,
  open,
  onKeyDown,
}: {
  checkout: ProjectCheckoutOption;
  saving: boolean;
  card: Card;
  column: Column;
  open: () => void;
  onKeyDown: (event: KeyboardEvent) => void;
}) {
  const { setNodeRef: setDrop, isOver } = useDroppable({
    id: card.id,
    data: { columnId: column.id, columnTitle: column.title },
  });
  const {
    setNodeRef: setDrag,
    listeners,
    isDragging,
  } = useDraggable({ id: card.id, data: { card }, disabled: saving });
  const ref = useCombinedRefs(setDrop, setDrag);
  return (
    <div ref={ref} className="relative mb-2" data-card={card.id}>
      {isOver ? <InsertionLine /> : null}
      <div
        className={cn(
          "rounded-lg transition-opacity duration-(--app-motion-duration-chip)",
          isDragging && "opacity-30",
        )}
      >
        <KanbanCard
          checkout={checkout}
          card={card}
          open={open}
          listeners={listeners}
          onKeyDown={onKeyDown}
        />
      </div>
    </div>
  );
}
