// FILE: Flip.tsx
// Purpose: Rows and chips that make room for each other: when one comes, goes or changes its
//          width, the others glide to their new place.
// Layer: Composer
// Exports: Flip

import { Component, createRef, type HTMLAttributes } from "react";

import { deckAnimate, deckMotionOff, deckSlide, SLIDE_MS } from "./deckMotion";

interface FlipProps extends HTMLAttributes<HTMLDivElement> {
  /** Changes whenever the children may have moved. */
  readonly flipKey: string;
  readonly axis: "left" | "top";
  /** A child that was not here before rises in. */
  readonly enter?: boolean;
}

/** Its moving children carry `data-flip` with a key of their own. */
export class Flip extends Component<FlipProps> {
  private readonly box = createRef<HTMLDivElement>();

  private places(): Map<string, number> {
    const places = new Map<string, number>();
    for (const child of this.box.current?.querySelectorAll<HTMLElement>("[data-flip]") ?? []) {
      places.set(child.dataset.flip!, child.getBoundingClientRect()[this.props.axis]);
    }
    return places;
  }

  override getSnapshotBeforeUpdate(previous: FlipProps) {
    return previous.flipKey === this.props.flipKey ? null : this.places();
  }

  override componentDidUpdate(
    _previous: FlipProps,
    _state: unknown,
    before: Map<string, number> | null,
  ) {
    if (before === null || deckMotionOff()) return;
    const { axis, enter = false } = this.props;
    for (const child of this.box.current?.querySelectorAll<HTMLElement>("[data-flip]") ?? []) {
      // The one under the pointer is moved by the pointer.
      if (child.dataset.dragging === "true") continue;
      const from = before.get(child.dataset.flip!);
      if (from === undefined) {
        if (enter) {
          deckAnimate(
            child,
            [
              { opacity: 0, transform: "translateY(8px)" },
              { opacity: 1, transform: "none" },
            ],
            { duration: SLIDE_MS },
          );
        }
        continue;
      }
      deckSlide(child, from, axis);
    }
  }

  override render() {
    const { flipKey: _flipKey, axis: _axis, enter: _enter, ...rest } = this.props;
    return <div ref={this.box} {...rest} />;
  }
}
