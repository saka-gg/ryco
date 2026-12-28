import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { settingsHubMessages } from "@ryco/client-runtime/i18n/messages/settingsHub";
import type { NodeConnectionStatus } from "@ryco/client-runtime/state/nodeRoutes";
import type { NodeRouteKind } from "@ryco/contracts/node-routes";
import { GripVerticalIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { useTranslation } from "../../../i18n";
import { Button } from "../../ui/button";
import { bestStatusOfKind, moveRoute, routeStateLabel } from "./connections.logic";
import { RouteIcon } from "./RouteIcon";

/**
 * The ways to a device in the order they are tried. Dragging a row, or "Use
 * first", changes it; with a device's own connection each row says how it is.
 */
export function RouteOrderList({
  label,
  order,
  connection,
  disabled = false,
  onChange,
}: {
  readonly label: string;
  readonly order: ReadonlyArray<NodeRouteKind>;
  /** One device's ways, or `undefined` where the order is for all of them. */
  readonly connection?: NodeConnectionStatus | null;
  readonly disabled?: boolean;
  readonly onChange: (order: ReadonlyArray<NodeRouteKind>) => void;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const to = order.findIndex((kind) => kind === over?.id);
    const kind = order.find((entry) => entry === active.id);
    if (kind === undefined || to === -1 || order[to] === kind) return;
    onChange(moveRoute(order, kind, to));
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToVerticalAxis, restrictToParentElement]}
      onDragEnd={onDragEnd}
    >
      <SortableContext
        items={[...order]}
        strategy={verticalListSortingStrategy}
        disabled={disabled}
      >
        <ol
          aria-label={label}
          className={cn(
            "relative divide-y divide-border/50 overflow-hidden transition-opacity",
            disabled && "opacity-60",
          )}
        >
          {order.map((kind, index) => (
            <RouteRow
              key={kind}
              kind={kind}
              index={index}
              disabled={disabled}
              connection={connection}
              onUseFirst={() => onChange(moveRoute(order, kind, 0))}
            />
          ))}
        </ol>
      </SortableContext>
    </DndContext>
  );
}

function RouteRow({
  kind,
  index,
  disabled,
  connection,
  onUseFirst,
}: {
  readonly kind: NodeRouteKind;
  readonly index: number;
  readonly disabled: boolean;
  readonly connection: NodeConnectionStatus | null | undefined;
  readonly onUseFirst: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: kind,
  });
  const t = useTranslation(settingsHubMessages);
  const name = t(`route.${kind}.name`);
  const detail = t(`route.${kind}.detail`);
  const status = connection ? bestStatusOfKind(connection.routes, kind) : null;
  const inUse = status?.state === "in-use";
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "group/route relative flex min-w-0 items-center gap-3 py-3 pr-4 pl-2",
        isDragging && "z-10 bg-popover shadow-lg/10",
      )}
    >
      <button
        type="button"
        disabled={disabled}
        aria-label={t("route.move", {
          way: name,
          position: t(`route.position.${POSITIONS[index] ?? 3}`),
        })}
        className="flex h-8 w-6 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground/50 outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing disabled:cursor-default"
        {...attributes}
        {...listeners}
      >
        <GripVerticalIcon aria-hidden className="size-4" />
      </button>
      <span
        aria-hidden
        className={cn(
          "flex size-9 shrink-0 items-center justify-center rounded-xl transition-colors",
          inUse ? "bg-success/12 text-success-foreground" : "bg-muted text-foreground",
        )}
      >
        <RouteIcon kind={kind} className="size-4.5" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-[13px]">{name}</p>
        <p className="mt-0.5 text-muted-foreground text-xs leading-relaxed">
          {connection === undefined ? detail : (status?.address ?? detail)}
        </p>
      </div>
      {index === 0 || disabled ? null : (
        <Button
          size="xs"
          variant="ghost"
          aria-label={t("route.useFirstLabel", { way: name })}
          className="opacity-0 transition-opacity focus-visible:opacity-100 group-hover/route:opacity-100"
          onClick={onUseFirst}
        >
          {t("route.useFirst")}
        </Button>
      )}
      {connection === undefined ? (
        index === 0 ? (
          <span className="shrink-0 text-muted-foreground text-xs">{t("route.triedFirst")}</span>
        ) : null
      ) : (
        <span
          className={cn(
            "shrink-0 text-right text-xs tabular-nums",
            inUse
              ? "text-success-foreground"
              : status?.state === "available"
                ? "text-foreground"
                : status?.state === "refused"
                  ? "text-warning-foreground"
                  : "text-muted-foreground",
          )}
        >
          {routeStateLabel(t, status, connection)}
        </span>
      )}
    </li>
  );
}

const POSITIONS = [0, 1, 2, 3] as const;
