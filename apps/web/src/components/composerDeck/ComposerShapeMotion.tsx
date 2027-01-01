// FILE: ComposerShapeMotion.tsx
// Purpose: The composer going from its one line to the open card and back: the card grows from its
//          bottom edge, what is written travels between its two places, and the controls stay put.
// Layer: Composer
// Exports: ComposerShapeMotion

import { Component, type RefObject } from "react";

import { deckAnimate, deckMotionOff } from "./deckMotion";

const SHAPE_MS = 420;
const APPEAR_MS = 320;

interface ComposerShapeMotionProps {
  readonly card: RefObject<HTMLElement | null>;
  readonly compact: boolean;
  /** Another thread's composer is a different card: nothing travels between the two. */
  readonly scope: string;
}

interface Places {
  readonly height: number;
  /** Distances from the card's bottom left corner, which does not move. */
  readonly text: { readonly x: number; readonly y: number } | null;
  readonly tray: number | null;
  readonly controls: ReadonlySet<Element>;
}

const GESTURES = ["pointerdown", "keydown", "wheel"] as const;

const TEXT = '[data-testid="composer-editor"]';
const CONTROLS =
  ".composer-bar-start > *, .composer-bar-end > *:not(.composer-mic), .composer-mic > *";

function readPlaces(card: HTMLElement): Places {
  const box = card.getBoundingClientRect();
  const text = card.querySelector(TEXT)?.getBoundingClientRect();
  const tray = card.querySelector(".composer-tray-box")?.getBoundingClientRect();
  return {
    height: box.height,
    text: text && text.width > 0 ? { x: text.left - box.left, y: text.top - box.bottom } : null,
    tray: tray && tray.height > 0 ? tray.top - box.bottom : null,
    controls: new Set(
      [...card.querySelectorAll(CONTROLS)].filter(
        (control) => control.getBoundingClientRect().width > 0,
      ),
    ),
  };
}

/** Renders nothing; React measures for it right before the shape changes. */
export class ComposerShapeMotion extends Component<ComposerShapeMotionProps> {
  private moves: ReadonlyArray<Animation> = [];
  /**
   * A chat that opens takes the keyboard a frame later, which opens the card. That is how the chat
   * starts, not something the reader did, so nothing moves for it.
   */
  private arriving = false;

  override componentDidMount() {
    this.arrive();
  }

  override getSnapshotBeforeUpdate(previous: ComposerShapeMotionProps): Places | null {
    const card = this.props.card.current;
    if (
      card === null ||
      previous.compact === this.props.compact ||
      previous.scope !== this.props.scope ||
      this.arriving ||
      deckMotionOff()
    ) {
      return null;
    }
    return readPlaces(card);
  }

  override componentDidUpdate(
    previous: ComposerShapeMotionProps,
    _state: unknown,
    before: Places | null,
  ) {
    const card = this.props.card.current;
    if (card === null) return;
    if (previous.scope !== this.props.scope) {
      this.stop();
      this.arrive();
    } else if (previous.compact !== this.props.compact) {
      this.stop();
      this.settle();
    }
    if (this.props.compact && !previous.compact) {
      // The one line shows how the draft starts.
      card.querySelector(TEXT)?.scrollTo(0, 0);
    }
    if (before === null) return;
    const after = readPlaces(card);
    const options = { duration: SHAPE_MS };
    const moves = [
      deckAnimate(
        card,
        [{ height: `${before.height}px` }, { height: `${after.height}px` }],
        options,
      ),
    ];
    const travel = (selector: string, x: number, y: number) => {
      const element = card.querySelector(selector);
      if (element === null) return;
      moves.push(
        deckAnimate(
          element,
          [{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }],
          options,
        ),
      );
    };
    if (before.text && after.text) {
      travel(".composer-text", before.text.x - after.text.x, before.text.y - after.text.y);
    }
    if (before.tray !== null && after.tray !== null) {
      travel(".composer-tray-box", 0, before.tray - after.tray);
    }
    for (const control of after.controls) {
      if (before.controls.has(control)) continue;
      moves.push(
        deckAnimate(
          control,
          [
            { opacity: 0, transform: "scale(0.6)" },
            { opacity: 1, transform: "none" },
          ],
          { duration: APPEAR_MS },
        ),
      );
    }
    this.moves = moves;
    card.dataset.moving = "";
    moves[0]!.onfinish = () => {
      if (this.moves === moves) this.stop();
    };
  }

  override componentWillUnmount() {
    this.stop();
    this.settle();
  }

  private arrive() {
    this.arriving = true;
    for (const type of GESTURES) {
      window.addEventListener(type, this.settle, { capture: true, passive: true });
    }
  }

  private readonly settle = () => {
    this.arriving = false;
    for (const type of GESTURES) window.removeEventListener(type, this.settle, { capture: true });
  };

  private stop() {
    for (const move of this.moves) move.cancel();
    this.moves = [];
    delete this.props.card.current?.dataset.moving;
  }

  override render() {
    return null;
  }
}
