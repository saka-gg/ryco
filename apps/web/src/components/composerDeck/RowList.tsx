// FILE: RowList.tsx
// Purpose: A list that keeps its rows: a new one rises in, a finished one closes, and the others
//          glide when their order changes.
// Layer: Composer
// Exports: RowList, RowListItem

import { Component, type ReactNode } from "react";

import { deckAnimate, deckMotionOff, deckSlide } from "./deckMotion";

export interface RowListItem {
  readonly id: string;
  readonly node: ReactNode;
  /** Under the pointer: it is moved by the pointer, not by the list. */
  readonly dragging?: boolean;
}

interface RowListProps {
  readonly items: ReadonlyArray<RowListItem>;
  readonly className?: string;
  readonly label?: string;
}

interface Row {
  readonly item: RowListItem;
  readonly leaving: boolean;
}

interface RowListState {
  readonly rows: ReadonlyArray<Row>;
}

const RISE_MS = 420;
const CLOSE_MS = 280;

/** The current rows, with those that left still in their old place until they have closed. */
function mergeRows(
  rows: ReadonlyArray<Row>,
  items: ReadonlyArray<RowListItem>,
): ReadonlyArray<Row> {
  const next: Row[] = items.map((item) => ({ item, leaving: false }));
  rows.forEach((row, index) => {
    if (items.some((item) => item.id === row.item.id)) return;
    const before = rows
      .slice(0, index)
      .findLast((other) => next.some(({ item }) => item.id === other.item.id));
    const at = before ? next.findIndex(({ item }) => item.id === before.item.id) + 1 : 0;
    next.splice(at, 0, { item: row.item, leaving: true });
  });
  return next;
}

export class RowList extends Component<RowListProps, RowListState> {
  static getDerivedStateFromProps(props: RowListProps, state: RowListState): RowListState {
    return { rows: mergeRows(state.rows, props.items) };
  }

  override state: RowListState = { rows: [] };

  private readonly elements = new Map<string, HTMLLIElement>();
  private readonly closing = new Map<string, Animation>();

  override getSnapshotBeforeUpdate(props: RowListProps) {
    const ids = (items: ReadonlyArray<RowListItem>) => items.map((item) => item.id).join("\n");
    if (ids(props.items) === ids(this.props.items)) return null;
    return new Map(
      [...this.elements].map(([id, element]) => [id, element.getBoundingClientRect().top]),
    );
  }

  override componentDidUpdate(
    props: RowListProps,
    _state: RowListState,
    before: Map<string, number> | null,
  ) {
    if (before === null) return;
    const still = deckMotionOff();
    const sameRows =
      props.items.length === this.props.items.length &&
      this.props.items.every((item) => before.has(item.id));
    for (const { item, leaving } of this.state.rows) {
      const element = this.elements.get(item.id);
      if (!element) continue;
      if (leaving) {
        this.close(item.id, element, still);
        continue;
      }
      this.closing.get(item.id)?.cancel();
      if (still || item.dragging) continue;
      if (!before.has(item.id)) {
        deckAnimate(
          element,
          [
            { opacity: 0, transform: "translateY(8px)" },
            { opacity: 1, transform: "none" },
          ],
          { duration: RISE_MS },
        );
      } else if (sameRows) {
        deckSlide(element, before.get(item.id)!, "top");
      }
    }
  }

  private close(id: string, element: HTMLLIElement, still: boolean) {
    if (this.closing.has(id)) return;
    const gone = () => {
      this.closing.delete(id);
      // One that came back meanwhile is a row again.
      this.setState((state) => ({
        rows: state.rows.filter((row) => row.item.id !== id || !row.leaving),
      }));
    };
    if (still) {
      gone();
      return;
    }
    const move = deckAnimate(
      element,
      [
        { height: `${element.offsetHeight}px`, opacity: 1 },
        { height: "0px", opacity: 0 },
      ],
      { duration: CLOSE_MS, fill: "forwards" },
    );
    this.closing.set(id, move);
    move.onfinish = gone;
    move.oncancel = gone;
  }

  override render() {
    return (
      <ul className={this.props.className} aria-label={this.props.label}>
        {this.state.rows.map(({ item, leaving }) => (
          <li
            key={item.id}
            ref={(element) => {
              if (element) this.elements.set(item.id, element);
              else this.elements.delete(item.id);
            }}
            className="deck-item"
            data-leaving={leaving || undefined}
            data-dragging={item.dragging || undefined}
            inert={leaving}
          >
            {item.node}
          </li>
        ))}
      </ul>
    );
  }
}
