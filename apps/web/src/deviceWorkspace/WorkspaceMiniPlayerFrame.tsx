// The drag and resize model follows t3code's ThreadPreviewMiniPlayer (pingdotgg/t3code, MIT); see
// THIRD_PARTY_NOTICES.md.
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { cn } from "~/lib/utils";
import { control, reveal } from "./miniPlayerStyles";
import { GripGlyph, SidebarPlacementGlyph } from "./miniPlayerGlyphs";
import {
  MINI_PLAYER_EDGE_GAP,
  MINI_PLAYER_RESIZE_DIRECTIONS,
  belowSidebarFrame,
  moveMiniPlayer,
  resizeMiniPlayer,
  resolveMiniPlayerFrame,
  type MiniPlayerFrame,
  type MiniPlayerObstacles,
  type MiniPlayerResizeDirection,
} from "./workspaceMiniPlayerLayout";
import type {
  WorkspaceMiniPlayerPosition,
  WorkspaceMiniPlayerSize,
} from "./workspaceMiniPlayerStore";

/*
 * The floating window itself. Interactive content keeps the pointer, and
 * the user moves it by its grip. A view-only image doubles as its own grip.
 * Both have eight resize handles and overlay actions. Placed inside the
 * chat column, clear of the composer. During a gesture the frame lives in
 * local state and is committed once, on release.
 */

const EDGE_CLASS: Record<MiniPlayerResizeDirection, string> = {
  north: "inset-x-3 -top-1 h-2 cursor-ns-resize",
  south: "inset-x-3 -bottom-1 h-2 cursor-ns-resize",
  east: "inset-y-3 -right-1 w-2 cursor-ew-resize",
  west: "inset-y-3 -left-1 w-2 cursor-ew-resize",
  "north-east": "-top-1 -right-1 size-3 cursor-nesw-resize",
  "south-west": "-bottom-1 -left-1 size-3 cursor-nesw-resize",
  "north-west": "-top-1 -left-1 size-3 cursor-nwse-resize",
  "south-east": "-bottom-1 -right-1 size-3 cursor-nwse-resize",
};

const EDGE_LABEL: Record<MiniPlayerResizeDirection, string> = {
  north: "top",
  south: "bottom",
  east: "right",
  west: "left",
  "north-east": "top right",
  "south-west": "bottom left",
  "north-west": "top left",
  "south-east": "bottom right",
};

// Read parent refs after commit, even if the chat and its player mount together.
function useMiniPlayerBounds(
  containerRef: RefObject<HTMLElement | null>,
  composerRef: RefObject<HTMLElement | null> | undefined,
) {
  const [bounds, setBounds] = useState<{
    container: WorkspaceMiniPlayerSize;
    obstacles: MiniPlayerObstacles;
  } | null>(null);
  useEffect(() => {
    const host = containerRef.current;
    if (!host) return;
    const composer = composerRef?.current;
    let rail: HTMLElement | null = null;
    let tile: HTMLElement | null = null;
    const measure = () => {
      const origin = host.getBoundingClientRect();
      const rect = composer?.getBoundingClientRect();
      const next =
        rect && rect.height > 0
          ? {
              left: rect.left - origin.left,
              right: rect.right - origin.left,
              height: Math.max(0, origin.bottom - rect.top),
            }
          : null;
      const header =
        Number.parseFloat(getComputedStyle(host).getPropertyValue("--chat-header-clearance")) || 0;
      const sidebar =
        rail && rail.offsetWidth && rail.parentElement?.offsetWidth
          ? {
              // Use the layout position, independent of the rail's entry animation.
              right:
                Math.round(rail.parentElement.getBoundingClientRect().left - origin.left) +
                rail.offsetLeft +
                rail.offsetWidth,
              bottom: Math.ceil(
                Math.max(
                  rail.getBoundingClientRect().bottom,
                  tile?.offsetHeight ? tile.getBoundingClientRect().bottom : 0,
                ) - origin.top,
              ),
            }
          : null;
      const container = { width: host.clientWidth, height: host.clientHeight };
      setBounds((current) =>
        current &&
        current.container.width === container.width &&
        current.container.height === container.height &&
        current.obstacles.composer?.left === next?.left &&
        current.obstacles.composer?.right === next?.right &&
        current.obstacles.composer?.height === next?.height &&
        current.obstacles.header === header &&
        current.obstacles.sidebar?.bottom === sidebar?.bottom &&
        current.obstacles.sidebar?.right === sidebar?.right
          ? current
          : { container, obstacles: { composer: next, header, sidebar } },
      );
    };
    const resize = new ResizeObserver(measure);
    // The overview mounts lazily and can be replaced by an inspection panel.
    // Watch only the row and its rail, never the scrolling message subtree.
    const tree = new MutationObserver(observe);
    function observe() {
      if (!host) return;
      resize.disconnect();
      tree.disconnect();
      resize.observe(host);
      if (composer) resize.observe(composer);
      if (host.parentElement) tree.observe(host.parentElement, { childList: true });
      const slot = host.nextElementSibling?.matches('[data-slot="crown-rail-slot"]')
        ? host.nextElementSibling
        : null;
      rail =
        slot?.querySelector<HTMLElement>('[data-slot="crown-overview"][data-state="open"]') ?? null;
      tile = rail?.querySelector<HTMLElement>('[data-slot="crown-preview-dock"]') ?? null;
      if (slot) {
        resize.observe(slot);
        tree.observe(slot, { childList: true });
        const root = slot.querySelector('[data-slot="crown-overview"]');
        if (root)
          tree.observe(root, {
            childList: true,
            attributes: true,
            attributeFilter: ["data-state"],
          });
      }
      if (rail) resize.observe(rail);
      if (tile) resize.observe(tile);
      measure();
    }
    observe();
    return () => {
      resize.disconnect();
      tree.disconnect();
    };
  }, [composerRef, containerRef]);
  return bounds;
}

type Gesture =
  | {
      readonly kind: "drag";
      readonly pointerId: number;
      readonly origin: WorkspaceMiniPlayerPosition;
      readonly start: MiniPlayerFrame;
    }
  | {
      readonly kind: "resize";
      readonly pointerId: number;
      readonly direction: MiniPlayerResizeDirection;
      readonly origin: WorkspaceMiniPlayerPosition;
      readonly start: MiniPlayerFrame;
    };

export function WorkspaceMiniPlayerFrame(props: {
  /** The chat column the window floats in. */
  readonly containerRef: RefObject<HTMLElement | null>;
  /** What the window keeps clear of, along the bottom. */
  readonly composerRef?: RefObject<HTMLElement | null>;
  /** A title gives interactive content a separate drag handle. */
  readonly interactiveTitle?: string;
  readonly label: string;
  /** Content width over height. */
  readonly aspect: number;
  readonly position: WorkspaceMiniPlayerPosition | null;
  readonly width: number | null;
  readonly onPlace: (frame: {
    readonly position: WorkspaceMiniPlayerPosition;
    readonly width?: number;
  }) => void;
  readonly actions: (sidebarButton: ReactNode) => ReactNode;
  readonly children: ReactNode;
}) {
  const { onPlace } = props;
  const bounds = useMiniPlayerBounds(props.containerRef, props.composerRef);
  const container = bounds?.container;
  const obstacles = bounds?.obstacles;
  const interactive = props.interactiveTitle !== undefined;
  const [live, setLiveState] = useState<MiniPlayerFrame | null>(null);
  const liveRef = useRef<MiniPlayerFrame | null>(null);
  const setLive = useCallback((next: MiniPlayerFrame | null) => {
    liveRef.current = next;
    setLiveState(next);
  }, []);
  const gesture = useRef<Gesture | null>(null);

  const resolved =
    container && obstacles && container.width > 0 && container.height > 0
      ? resolveMiniPlayerFrame({
          width: props.width,
          position: props.position,
          aspect: props.aspect,
          container,
          obstacles,
        })
      : null;
  const frame = live ?? resolved;

  const begin = useCallback(
    (event: ReactPointerEvent<HTMLElement>, direction: MiniPlayerResizeDirection | null) => {
      if (event.button !== 0 || !resolved || gesture.current) return;
      event.preventDefault();
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // A pointer the browser no longer tracks; the gesture still follows its events.
      }
      const origin = { x: event.clientX, y: event.clientY };
      gesture.current =
        direction === null
          ? { kind: "drag", pointerId: event.pointerId, origin, start: resolved }
          : { kind: "resize", pointerId: event.pointerId, direction, origin, start: resolved };
      setLive(resolved);
    },
    [resolved, setLive],
  );

  const move = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const current = gesture.current;
      if (!current || current.pointerId !== event.pointerId || !container || !obstacles) return;
      const delta = { x: event.clientX - current.origin.x, y: event.clientY - current.origin.y };
      if (current.kind === "drag") {
        setLive(moveMiniPlayer(current.start, delta, container, obstacles, props.aspect));
        return;
      }
      setLive(
        resizeMiniPlayer({
          start: current.start,
          direction: current.direction,
          delta,
          aspect: props.aspect,
          container,
          obstacles,
        }),
      );
    },
    [container, obstacles, props.aspect, setLive],
  );

  const end = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const current = gesture.current;
      if (!current || current.pointerId !== event.pointerId) return;
      gesture.current = null;
      const final = liveRef.current;
      setLive(null);
      if (!final) return;
      const { width, height: _height, ...position } = final;
      // Pulling a scaled device out of the rail should keep its on-screen size.
      const pulledOut =
        current.start.sidebarOffset !== undefined && position.sidebarOffset === undefined;
      onPlace(current.kind === "resize" || pulledOut ? { position, width } : { position });
    },
    [onPlace, setLive],
  );

  // A gesture never outlives the window's source.
  useEffect(() => () => void (gesture.current = null), []);

  if (!frame || !container || !obstacles) return null;
  const pinned = props.position?.sidebarOffset !== undefined;
  const placementLabel = pinned ? "Return to chat" : "Place below sidebar";
  const sidebarButton =
    pinned || belowSidebarFrame(container, obstacles, props.aspect, props.width) ? (
      <button
        type="button"
        className={control}
        aria-label={placementLabel}
        title={placementLabel}
        aria-pressed={pinned}
        onClick={() => {
          const { x, y } = props.position ?? frame;
          onPlace({
            position: pinned
              ? { x: Math.min(x, container.width - frame.width - MINI_PLAYER_EDGE_GAP), y }
              : { x, y, sidebarOffset: 0 },
          });
        }}
      >
        <SidebarPlacementGlyph pinned={pinned} className="size-3.5" />
      </button>
    ) : null;
  const compact = frame.width < 160 && sidebarButton !== null;
  const handle = (
    <button
      type="button"
      data-slot="workspace-mini-player-handle"
      aria-label={interactive ? "Move device" : "Move preview"}
      title="Drag or use arrow keys to move"
      className={cn(
        "cursor-grab touch-none active:cursor-grabbing",
        interactive
          ? control
          : "absolute inset-0 size-full rounded-xl ring-1 ring-black/10 ring-inset focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
      )}
      onPointerDown={(event) => begin(event, null)}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 40 : 10;
        const x = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
        const y = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
        if (x || y) {
          event.preventDefault();
          event.stopPropagation();
          const {
            width,
            height: _height,
            ...position
          } = moveMiniPlayer(frame, { x, y }, container, obstacles, props.aspect);
          onPlace(
            pinned && position.sidebarOffset === undefined ? { position, width } : { position },
          );
        }
      }}
    >
      {interactive ? <GripGlyph className="pointer-events-none size-4" /> : null}
    </button>
  );
  return (
    <div
      role={interactive ? "dialog" : "region"}
      aria-label={props.label}
      data-slot="workspace-mini-player"
      className="group/player absolute z-30 flex select-none flex-col rounded-xl shadow-[0_3px_8px_#0002,0_14px_38px_#0003] [-webkit-app-region:no-drag]"
      style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height }}
    >
      <div className="relative flex size-full flex-col overflow-hidden rounded-xl bg-card">
        {props.children}
        {interactive ? (
          <div
            className={cn(
              "pointer-events-none absolute inset-x-0 top-0 z-10 items-center gap-0.5 bg-linear-to-b from-black/50 to-transparent px-1.5 pt-1.5 pb-4 text-white [&_button]:shrink",
              compact ? "grid grid-cols-3 justify-items-center" : "flex",
              reveal,
            )}
          >
            {handle}
            {!compact ? (
              <span className="min-w-0 flex-1 truncate text-xs font-medium drop-shadow-md">
                {props.interactiveTitle}
              </span>
            ) : null}
            {props.actions(sidebarButton)}
          </div>
        ) : (
          <>
            {handle}
            {props.actions(sidebarButton)}
          </>
        )}
      </div>
      {MINI_PLAYER_RESIZE_DIRECTIONS.map((direction) => (
        <div
          key={direction}
          role="separator"
          aria-label={`Resize from the ${EDGE_LABEL[direction]} edge`}
          data-resize={direction}
          className={cn("absolute z-20 touch-none", EDGE_CLASS[direction])}
          onPointerDown={(event) => begin(event, direction)}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
          onLostPointerCapture={end}
        />
      ))}
    </div>
  );
}
