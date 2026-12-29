// Adapted from t3code's previewMiniPlayerLayout (pingdotgg/t3code, MIT); see THIRD_PARTY_NOTICES.md.
import type {
  WorkspaceMiniPlayerPosition,
  WorkspaceMiniPlayerSize,
} from "./workspaceMiniPlayerStore";

/*
 * Where the mini-player sits and how big it is, inside the chat column. The
 * window keeps its source's aspect ratio, stays a gap away from every edge,
 * and keeps clear of the composer below it.
 */

export const MINI_PLAYER_EDGE_GAP = 12;
// Three 28px buttons, two 2px gaps and 6px padding on either side.
const MIN_SIDEBAR_WIDTH = 100;
const DEFAULT_BOX = { width: 300, height: 560 } as const;
const MIN_SIZE = { width: 160, height: 88 } as const;

export type MiniPlayerResizeDirection =
  | "north"
  | "south"
  | "east"
  | "west"
  | "north-east"
  | "north-west"
  | "south-east"
  | "south-west";

export const MINI_PLAYER_RESIZE_DIRECTIONS: readonly MiniPlayerResizeDirection[] = [
  "north",
  "south",
  "east",
  "west",
  "north-east",
  "north-west",
  "south-east",
  "south-west",
];

export interface MiniPlayerFrame extends WorkspaceMiniPlayerPosition, WorkspaceMiniPlayerSize {}

/**
 * What the window must keep clear of: the composer's span along the bottom,
 * and the chat header floating along the top.
 */
export interface MiniPlayerObstacles {
  readonly composer: {
    readonly left: number;
    readonly right: number;
    readonly height: number;
  } | null;
  /** Height of the header bar over the column's top edge. */
  readonly header?: number;
  /** The right rail and any browser tile below it, relative to the chat column. */
  readonly sidebar?: { readonly right: number; readonly bottom: number } | null;
}

const NO_OBSTACLES: MiniPlayerObstacles = { composer: null };

const ceilingOf = (obstacles: MiniPlayerObstacles) =>
  Math.max(MINI_PLAYER_EDGE_GAP, obstacles.header ?? 0);

interface Span {
  readonly left: number;
  readonly right: number;
}
const spanOf = (x: number, width: number): Span => ({ left: x, right: x + width });
const spansOverlap = (a: Span, b: Span) => a.left < b.right && a.right > b.left;

function floorFor(
  span: Span,
  container: WorkspaceMiniPlayerSize,
  obstacles: MiniPlayerObstacles,
): number {
  const { composer } = obstacles;
  return composer && spansOverlap(span, composer)
    ? container.height - Math.max(0, composer.height)
    : container.height;
}

// Allow room for the two rows of overlay controls.
const minimumWidth = (aspect: number) => Math.max(MIN_SIZE.width, MIN_SIZE.height * aspect);

function fitWidth(
  desired: number,
  aspect: number,
  max: WorkspaceMiniPlayerSize,
  minimum = minimumWidth(aspect),
): WorkspaceMiniPlayerSize {
  const width = Math.min(
    Math.max(desired, minimum),
    Math.max(1, max.width),
    Math.max(1, max.height * aspect),
  );
  return { width: Math.round(width), height: Math.round(width / aspect) };
}

function defaultWidth(aspect: number): number {
  return Math.min(DEFAULT_BOX.width, DEFAULT_BOX.height * aspect);
}

/** Fit a tall device below the rail without changing its preferred floating size. */
export function belowSidebarFrame(
  container: WorkspaceMiniPlayerSize,
  obstacles: MiniPlayerObstacles,
  aspect: number,
  width: number | null,
  offset = 0,
): MiniPlayerFrame | null {
  const sidebar = obstacles.sidebar;
  if (!sidebar) return null;
  const gap = MINI_PLAYER_EDGE_GAP;
  const top = Math.max(ceilingOf(obstacles), sidebar.bottom + gap);
  const desired = Math.min(width ?? defaultWidth(aspect), sidebar.right - gap);
  const floor =
    floorFor({ left: sidebar.right - desired, right: sidebar.right }, container, obstacles) - gap;
  // Round down here so a tall phone never extends past the composer.
  const fittedWidth = Math.min(desired, Math.floor((floor - top) * aspect));
  const size = { width: fittedWidth, height: Math.round(fittedWidth / aspect) };
  // A short pane may have no usable room beneath the rail. Fall back to the
  // chat without forgetting the anchor so it can return when space opens up.
  if (size.width < MIN_SIDEBAR_WIDTH || size.height < MIN_SIZE.height) return null;
  const sidebarOffset = Math.max(0, Math.min(offset, floor - top - size.height));
  return { x: sidebar.right - size.width, y: top + sidebarOffset, ...size, sidebarOffset };
}

/** Dragging and arrow keys use the same snap target. Allow pulling back out to the left. */
export function moveMiniPlayer(
  start: MiniPlayerFrame,
  delta: WorkspaceMiniPlayerPosition,
  container: WorkspaceMiniPlayerSize,
  obstacles: MiniPlayerObstacles,
  aspect: number,
): MiniPlayerFrame {
  const position = { x: start.x + delta.x, y: start.y + delta.y };
  const sidebar = obstacles.sidebar;
  if (
    sidebar &&
    position.x + start.width >= sidebar.right - 6 &&
    position.y >= sidebar.bottom - 6
  ) {
    const docked = belowSidebarFrame(
      container,
      obstacles,
      aspect,
      start.width,
      position.y - sidebar.bottom - MINI_PLAYER_EDGE_GAP,
    );
    if (docked) return docked;
  }
  return resolveMiniPlayerFrame({ position, width: start.width, aspect, container, obstacles });
}

export function clampMiniPlayerPosition(
  position: WorkspaceMiniPlayerPosition,
  container: WorkspaceMiniPlayerSize,
  size: WorkspaceMiniPlayerSize,
  obstacles: MiniPlayerObstacles = NO_OBSTACLES,
): WorkspaceMiniPlayerPosition {
  const gap = MINI_PLAYER_EDGE_GAP;
  const ceiling = ceilingOf(obstacles);
  const chatRight = container.width - gap;
  const sidebar = obstacles.sidebar;
  const right = sidebar && position.y >= sidebar.bottom + gap ? sidebar.right : chatRight;
  let x = Math.min(Math.max(position.x, gap), Math.max(gap, right - size.width));
  const floor = floorFor(spanOf(x, size.width), container, obstacles);
  const y = Math.min(Math.max(position.y, ceiling), Math.max(ceiling, floor - size.height - gap));
  // The composer may have pushed the frame up into the sidebar's vertical span.
  if (sidebar && y < sidebar.bottom + gap) x = Math.min(x, Math.max(gap, chatRight - size.width));
  return { x, y };
}

/**
 * The frame for a stored placement in this container. Clamped per layout and
 * not written back, so a narrow window keeps the width the user chose for a
 * wide one.
 */
export function resolveMiniPlayerFrame(input: {
  readonly width: number | null;
  readonly position: WorkspaceMiniPlayerPosition | null;
  /** Content aspect ratio, width over height. */
  readonly aspect: number;
  readonly container: WorkspaceMiniPlayerSize;
  readonly obstacles?: MiniPlayerObstacles;
}): MiniPlayerFrame {
  const { position, aspect, container, obstacles = NO_OBSTACLES } = input;
  const gap = MINI_PLAYER_EDGE_GAP;
  if (position?.sidebarOffset !== undefined) {
    const docked = belowSidebarFrame(
      container,
      obstacles,
      aspect,
      input.width,
      position.sidebarOffset,
    );
    if (docked) return docked;
  }
  const span = position && input.width ? spanOf(position.x, input.width) : null;
  const available = {
    width: container.width - gap * 2,
    height:
      (span
        ? floorFor(span, container, obstacles)
        : container.height - Math.max(0, obstacles.composer?.height ?? 0)) -
      ceilingOf(obstacles) -
      gap,
  };
  const size = fitWidth(
    input.width ?? defaultWidth(aspect),
    aspect,
    available,
    input.width ?? undefined,
  );
  const anchored = position ?? { x: container.width - gap - size.width, y: ceilingOf(obstacles) };
  return { ...clampMiniPlayerPosition(anchored, container, size, obstacles), ...size };
}

/** Resize from an edge or corner, keeping the aspect ratio and the opposite edge in place. */
export function resizeMiniPlayer(input: {
  readonly start: MiniPlayerFrame;
  readonly direction: MiniPlayerResizeDirection;
  readonly delta: WorkspaceMiniPlayerPosition;
  readonly aspect: number;
  readonly container: WorkspaceMiniPlayerSize;
  readonly obstacles?: MiniPlayerObstacles;
}): MiniPlayerFrame {
  const { start, direction, delta, aspect, container, obstacles = NO_OBSTACLES } = input;
  const gap = MINI_PLAYER_EDGE_GAP;
  const east = direction.includes("east");
  const west = direction.includes("west");
  const north = direction.includes("north");
  const south = direction.includes("south");
  const right = start.x + start.width;
  const bottom = start.y + start.height;
  const floor = floorFor(spanOf(start.x, start.width), container, obstacles);
  const sidebar = obstacles.sidebar;
  const edge = sidebar && start.y >= sidebar.bottom + gap ? sidebar.right : container.width - gap;
  const ceiling =
    sidebar && right > container.width - gap ? sidebar.bottom + gap : ceilingOf(obstacles);
  const max = {
    width: west ? right - gap : east ? edge - start.x : edge - gap,
    height: north ? bottom - ceiling : south ? floor - gap - start.y : floor - ceiling - gap,
  };
  const desiredWidth = start.width + (east ? delta.x : west ? -delta.x : 0);
  const desiredContentHeight = start.height + (south ? delta.y : north ? -delta.y : 0);
  const horizontal = east || west;
  const vertical = north || south;
  // Project onto the aspect-ratio diagonal; switching on the dominant axis
  // jumps when the two axes move in opposite directions.
  const desired =
    horizontal && vertical
      ? (desiredWidth + desiredContentHeight / aspect) / (1 + 1 / aspect ** 2)
      : horizontal
        ? desiredWidth
        : desiredContentHeight * aspect;
  const size = fitWidth(desired, aspect, max, Math.min(start.width, minimumWidth(aspect)));
  if (start.sidebarOffset !== undefined && sidebar) {
    const offset = north ? bottom - size.height - sidebar.bottom - gap : start.sidebarOffset;
    const docked = belowSidebarFrame(container, obstacles, aspect, size.width, offset);
    if (docked) return docked;
  }
  const position = clampMiniPlayerPosition(
    { x: west ? right - size.width : start.x, y: north ? bottom - size.height : start.y },
    container,
    size,
    obstacles,
  );
  return { ...position, ...size };
}
