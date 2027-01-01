// FILE: Morph.tsx
// Purpose: A box whose content changes: it goes from the old height to the new one while the old
//          content fades and the new one rises in. Interrupted, it carries on from where it is.
// Layer: Composer
// Exports: Morph, MorphItem

import { Component, createRef, type ReactNode } from "react";

import { cn } from "../../lib/utils";
import { deckAnimate, deckMotionOff, SLIDE_MS } from "./deckMotion";

export interface MorphItem {
  readonly id: string;
  readonly node: ReactNode;
}

interface MorphProps {
  readonly items: ReadonlyArray<MorphItem>;
  /** The item in view; null closes the box. */
  readonly shown: string | null;
  /** Where the next item slides in from, in px; without it, and as the first one, it rises. */
  readonly from?: number;
  /** Changes when the shown item grows or shrinks and the box should follow. */
  readonly sizeKey?: string;
  /** Items out of view stay mounted, so what was typed or ticked in them survives. */
  readonly keepMounted?: boolean;
  readonly className?: string;
}

interface MorphState {
  readonly shown: string | null;
  /** The shown item as last rendered: what fades out once it is gone from `items`. */
  readonly last: MorphItem | null;
  readonly leaving: ReadonlyArray<MorphItem>;
}

const FADE_MS = 140;
const HEIGHT_MS = 340;
const RESIZE_MS = 220;
const RISE_MS = 300;

export class Morph extends Component<MorphProps, MorphState> {
  static getDerivedStateFromProps(props: MorphProps, state: MorphState): Partial<MorphState> {
    const current = props.items.find((item) => item.id === props.shown) ?? null;
    const shown = current === null ? null : current.id;
    if (shown === state.shown) return { last: current };
    if (deckMotionOff()) return { shown, last: current, leaving: [] };
    const leaving = state.leaving.filter((item) => item.id !== shown);
    return {
      shown,
      last: current,
      leaving: state.last === null ? leaving : [...leaving, state.last],
    };
  }

  override state: MorphState = { shown: null, last: null, leaving: [] };

  private readonly box = createRef<HTMLDivElement>();
  private readonly layers = new Map<string, HTMLDivElement>();
  private heightMove: Animation | null = null;

  override getSnapshotBeforeUpdate(props: MorphProps, state: MorphState) {
    const box = this.box.current;
    if (box === null) return null;
    if (state.shown === this.state.shown && props.sizeKey === this.props.sizeKey) return null;
    return {
      height: box.getBoundingClientRect().height,
      hadFocus: box.contains(document.activeElement),
    };
  }

  override componentDidUpdate(
    _props: MorphProps,
    previous: MorphState,
    before: { readonly height: number; readonly hadFocus: boolean } | null,
  ) {
    const box = this.box.current;
    if (before === null || box === null) return;
    const { shown } = this.state;
    const swapped = previous.shown !== shown;
    this.heightMove?.cancel();
    this.heightMove = null;
    const next = shown === null ? undefined : this.layers.get(shown);
    // The keyboard stays where it was: on what took the place of the answered one.
    if (swapped && before.hadFocus && next && !box.contains(document.activeElement)) {
      next.focus({ preventScroll: true });
    }
    if (deckMotionOff()) return;
    const height = next?.offsetHeight ?? 0;
    if (Math.abs(before.height - height) > 0.5) {
      this.heightMove = deckAnimate(
        box,
        [{ height: `${before.height}px` }, { height: `${height}px` }],
        { duration: swapped ? HEIGHT_MS : RESIZE_MS },
      );
    }
    if (!swapped) return;
    if (previous.shown !== null) this.fadeOut(previous.shown);
    if (!next) return;
    for (const animation of next.getAnimations()) animation.cancel();
    const { from } = this.props;
    if (from && previous.shown !== null) {
      deckAnimate(
        next,
        [
          { opacity: 0, transform: `translateX(${from}px)` },
          { opacity: 1, transform: "none" },
        ],
        { duration: SLIDE_MS },
      );
    } else {
      deckAnimate(
        next,
        [
          { opacity: 0, transform: "translateY(6px)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: RISE_MS, delay: 50, fill: "backwards" },
      );
    }
  }

  private fadeOut(id: string) {
    const layer = this.layers.get(id);
    const gone = () =>
      this.setState((state) =>
        state.leaving.some((item) => item.id === id)
          ? { ...state, leaving: state.leaving.filter((item) => item.id !== id) }
          : null,
      );
    if (!layer) {
      gone();
      return;
    }
    for (const animation of layer.getAnimations()) animation.cancel();
    layer.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: FADE_MS,
      fill: "forwards",
    }).onfinish = gone;
  }

  override render() {
    const { items, keepMounted = false, className } = this.props;
    const { shown, leaving } = this.state;
    const isLeaving = (id: string) => leaving.some((item) => item.id === id);
    const layers = [
      ...items.filter((item) => keepMounted || item.id === shown || isLeaving(item.id)),
      ...leaving.filter((item) => !items.some((other) => other.id === item.id)),
    ];
    return (
      <div ref={this.box} className={cn("deck-morph", className)} data-on={shown !== null}>
        {layers.map((item) => {
          const state = item.id === shown ? "shown" : isLeaving(item.id) ? "leaving" : "kept";
          return (
            <div
              key={item.id}
              ref={(element) => {
                if (element) this.layers.set(item.id, element);
                else this.layers.delete(item.id);
              }}
              className="deck-layer"
              data-layer={state}
              tabIndex={-1}
              inert={state !== "shown"}
            >
              {item.node}
            </div>
          );
        })}
      </div>
    );
  }
}
