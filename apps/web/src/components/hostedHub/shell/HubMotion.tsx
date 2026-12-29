import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { cn } from "~/lib/utils";
import { readMotionDurationMs } from "../../../lib/perf/motion";

/**
 * How the Hub's pages move: transform and opacity only, on the house durations,
 * which are zero under reduced motion (the system's or the app's own setting).
 *
 * Something moves because the person or the data changed it. A poll that answers
 * the same again moves nothing, and nothing here holds back a press.
 */

const GENTLE = "cubic-bezier(0.22, 1, 0.36, 1)";

/** Longer than the last item's delay and duration together (`.hub-enter`). */
const ENTRANCE_MS = 700;

type HubEntrancePage = "home" | "apps" | "connect" | "connections" | "add-device";
const enteredPages = new Set<HubEntrancePage>();

/**
 * True while a page's entrance plays: once per page load, from the moment its
 * content is there (`ready`). A visit that comes back, a refresh and a list that
 * reorders later never replay it.
 */
export function useHubEntrance(page: HubEntrancePage, ready = true): boolean {
  const [phase, setPhase] = useState<"waiting" | "playing" | "done">(() =>
    enteredPages.has(page) ? "done" : ready ? "playing" : "waiting",
  );
  // During render, so the content's first paint already belongs to the entrance.
  if (phase === "waiting" && ready) setPhase("playing");
  useEffect(() => {
    if (phase !== "playing") return;
    enteredPages.add(page);
    const timer = globalThis.setTimeout(() => setPhase("done"), ENTRANCE_MS);
    return () => globalThis.clearTimeout(timer);
  }, [page, phase]);
  return phase === "playing";
}

export function resetHubEntrancesForTests(): void {
  enteredPages.clear();
}

/** One item of an entrance (`.hub-enter`), at its place in the stagger. */
export function HubEntrance({
  index,
  active,
  className,
  children,
}: {
  /** Its place in the stagger. */
  readonly index: number;
  readonly active: boolean;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className={cn(active && "hub-enter", className)} style={hubEntranceStyle(index, active)}>
      {children}
    </div>
  );
}

export function hubEntranceStyle(index: number, active: boolean): CSSProperties | undefined {
  return active ? ({ "--i": index } as CSSProperties) : undefined;
}

interface Place {
  readonly left: number;
  readonly top: number;
}

/** Names an item of a list that {@link useHubListMotion} moves. */
export const HUB_ITEM_ATTRIBUTE = "data-hub-item";

function itemsOf(list: HTMLElement): ReadonlyArray<HTMLElement> {
  return Array.from(list.querySelectorAll<HTMLElement>(`:scope > [${HUB_ITEM_ATTRIBUTE}]`));
}

function placesOf(items: ReadonlyArray<HTMLElement>): ReadonlyMap<string, Place> {
  return new Map(
    items.map((item) => [
      item.getAttribute(HUB_ITEM_ATTRIBUTE)!,
      { left: item.offsetLeft, top: item.offsetTop },
    ]),
  );
}

/** How far a move under way still shows the item from its place. */
function shiftOf(item: HTMLElement): Place {
  if (item.getAnimations().length === 0) return { left: 0, top: 0 };
  const { m41, m42 } = new DOMMatrixReadOnly(getComputedStyle(item).transform);
  return { left: m41, top: m42 };
}

/**
 * Moves a list's items to their new places when `order` changes, brings a new
 * one in, and does nothing on any other render. Works for a grid as for a
 * column. A move that is interrupted goes on from where it is on screen.
 *
 * The list must be positioned (`relative`): places are read as offsets inside
 * it, so scrolling and content that grows above it are no movement. Mount the
 * component that calls this together with the list, and position its items too,
 * so that one can pass in front of another.
 */
export function useHubListMotion<List extends HTMLElement>(order: string): RefObject<List | null> {
  const listRef = useRef<List>(null);
  const placesRef = useRef<ReadonlyMap<string, Place>>(new Map());
  const orderRef = useRef(order);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const record = () => {
      placesRef.current = placesOf(itemsOf(list));
    };
    record();
    // A row that grew, or another column count, is a new resting place, not a move.
    const observer = new ResizeObserver(record);
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (orderRef.current === order) return;
    orderRef.current = order;
    const list = listRef.current;
    if (!list) return;
    const items = itemsOf(list);
    const before = placesRef.current;
    const after = placesOf(items);
    placesRef.current = after;
    const duration = readMotionDurationMs("--app-motion-duration-pane", 360);
    if (duration === 0) return;
    for (const item of items) {
      const id = item.getAttribute(HUB_ITEM_ATTRIBUTE)!;
      const from = before.get(id);
      const to = after.get(id)!;
      if (from === undefined) {
        item.animate([{ opacity: 0, transform: "translateY(6px)" }, {}], {
          duration,
          easing: GENTLE,
        });
        continue;
      }
      const shift = shiftOf(item);
      const x = from.left - to.left + shift.left;
      const y = from.top - to.top + shift.top;
      if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5) continue;
      for (const animation of item.getAnimations()) animation.cancel();
      // A row has no surface of its own, so for as long as it travels it gets the list's: no
      // text shows through another's. What moves up passes in front. An animation of its own,
      // because these two would take the movement off the compositor.
      const carried: Keyframe = {
        zIndex: y > 0 ? "1" : "0",
        ...(item.classList.contains("app-surface") ? {} : { backgroundColor: "var(--popover)" }),
      };
      item.animate([carried, carried], { duration });
      item.animate([{ transform: `translate(${String(x)}px, ${String(y)}px)` }, {}], {
        duration,
        easing: GENTLE,
      });
    }
  }, [order]);

  return listRef;
}

/** Plays `keyframes` on the element when `value` becomes another one, never when it mounts. */
export function useHubChangeMotion<Element extends HTMLElement>(
  value: unknown,
  keyframes: Keyframe[],
  /** Only for a change to this value; any change without it. */
  when?: unknown,
): RefObject<Element | null> {
  const ref = useRef<Element>(null);
  const shownRef = useRef(value);
  useLayoutEffect(() => {
    if (Object.is(shownRef.current, value)) return;
    shownRef.current = value;
    if (when !== undefined && !Object.is(when, value)) return;
    const duration = readMotionDurationMs("--app-motion-duration-stack", 260);
    if (duration === 0) return;
    ref.current?.animate(keyframes, { duration, easing: GENTLE });
  });
  return ref;
}

const TEXT_CHANGED: Keyframe[] = [{ opacity: 0, transform: "translateY(3px)" }, {}];

/** Words about a state: when they change, the new ones rise in where the old ones were. */
export function HubChangingText({
  text,
  className,
}: {
  readonly text: string;
  readonly className?: string;
}) {
  const ref = useHubChangeMotion<HTMLSpanElement>(text, TEXT_CHANGED);
  return (
    <span ref={ref} className={cn("inline-block tabular-nums", className)}>
      {text}
    </span>
  );
}

const STATUS_ARRIVED: Keyframe[] = [
  { opacity: 0.5, transform: "scale(1)" },
  { opacity: 0, transform: "scale(3.4)" },
];

/** A state's dot. Turning live is seen: one ring leaves it, once. */
export function HubStatusDot({
  live,
  className,
  children,
}: {
  readonly live: boolean;
  /** Its size and its colours. */
  readonly className: string;
  /** Behind the dot, such as a pulse. */
  readonly children?: ReactNode;
}) {
  const ringRef = useHubChangeMotion<HTMLSpanElement>(live, STATUS_ARRIVED, true);
  return (
    <span aria-hidden className={cn("relative flex shrink-0 rounded-full", className)}>
      {children}
      <span ref={ringRef} className="absolute inset-0 rounded-full bg-success opacity-0" />
    </span>
  );
}
