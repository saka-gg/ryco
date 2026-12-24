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
import { GripGlyph } from "./miniPlayerGlyphs";
import {
  MINI_PLAYER_RESIZE_DIRECTIONS,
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
function useElementSize(ref: RefObject<HTMLElement | null>): WorkspaceMiniPlayerSize | null {
  const [size, setSize] = useState<WorkspaceMiniPlayerSize | null>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      const next = { width: element.clientWidth, height: element.clientHeight };
      setSize((current) =>
        current?.width === next.width && current.height === next.height ? current : next,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

function useComposerObstacle(
  containerRef: RefObject<HTMLElement | null>,
  composerRef: RefObject<HTMLElement | null> | undefined,
): MiniPlayerObstacles {
  const [obstacles, setObstacles] = useState<MiniPlayerObstacles>({ composer: null });
  useEffect(() => {
    const composer = composerRef?.current;
    const host = containerRef.current;
    if (!composer || !host) return;
    const measure = () => {
      const hostRect = host.getBoundingClientRect();
      const rect = composer.getBoundingClientRect();
      const next =
        rect.height > 0
          ? {
              left: rect.left - hostRect.left,
              right: rect.right - hostRect.left,
              height: Math.max(0, hostRect.bottom - rect.top),
            }
          : null;
      // The chat publishes its floating header's height on the column.
      const header =
        Number.parseFloat(getComputedStyle(host).getPropertyValue("--chat-header-clearance")) || 0;
      setObstacles((current) =>
        current.composer?.left === next?.left &&
        current.composer?.right === next?.right &&
        current.composer?.height === next?.height &&
        current.header === header
          ? current
          : { composer: next, header },
      );
    };
    measure();
    // The composer's span is measured against the column, so either resizing moves it.
    const observer = new ResizeObserver(measure);
    observer.observe(composer);
    observer.observe(host);
    return () => observer.disconnect();
  }, [composerRef, containerRef]);
  return obstacles;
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
  readonly actions: ReactNode;
  readonly children: ReactNode;
}) {
  const { onPlace } = props;
  const container = useElementSize(props.containerRef);
  const obstacles = useComposerObstacle(props.containerRef, props.composerRef);
  const interactive = props.interactiveTitle !== undefined;
  const [live, setLiveState] = useState<MiniPlayerFrame | null>(null);
  const liveRef = useRef<MiniPlayerFrame | null>(null);
  const setLive = useCallback((next: MiniPlayerFrame | null) => {
    liveRef.current = next;
    setLiveState(next);
  }, []);
  const gesture = useRef<Gesture | null>(null);

  const resolved =
    container && container.width > 0 && container.height > 0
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
      if (!current || current.pointerId !== event.pointerId || !container) return;
      const delta = { x: event.clientX - current.origin.x, y: event.clientY - current.origin.y };
      if (current.kind === "drag") {
        const next = resolveMiniPlayerFrame({
          width: current.start.width,
          position: { x: current.start.x + delta.x, y: current.start.y + delta.y },
          aspect: props.aspect,
          container,
          obstacles,
        });
        setLive(next);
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
      onPlace(
        current.kind === "drag"
          ? { position: { x: final.x, y: final.y } }
          : { position: { x: final.x, y: final.y }, width: final.width },
      );
    },
    [onPlace, setLive],
  );

  // A gesture never outlives the window's source.
  useEffect(() => () => void (gesture.current = null), []);

  if (!frame) return null;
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
          onPlace({ position: { x: frame.x + x, y: frame.y + y } });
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
              "pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center gap-0.5 bg-linear-to-b from-black/50 to-transparent px-1.5 pt-1.5 pb-4 text-white [&_button]:shrink",
              reveal,
            )}
          >
            {handle}
            <span className="min-w-0 flex-1 truncate text-xs font-medium drop-shadow-md">
              {props.interactiveTitle}
            </span>
            {props.actions}
          </div>
        ) : (
          <>
            {handle}
            {props.actions}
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
