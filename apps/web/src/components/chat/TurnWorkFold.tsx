// FILE: TurnWorkFold.tsx
// Purpose: The wrapper of every row that folds away under its turn's header: it opens and closes
//          with the turn (turnFoldMotion.ts, `turn-work` in index.css).
// Layer: Chat timeline
// Exports: TurnWorkFold

import { useState, type ReactNode } from "react";

import type { TurnFoldMotionKind } from "./turnFoldMotion";

export function TurnWorkFold(props: {
  /** The turn's fold is opening onto this row, or closing over it. */
  readonly motion: TurnFoldMotionKind | null;
  readonly children: ReactNode;
}) {
  // A row that scrolls in while the fold closes is on its way out: it takes no room.
  const [mountedClosing] = useState(props.motion === "closing");
  if (mountedClosing && props.motion === "closing") return null;
  return (
    <div className="turn-work" data-fold-motion={props.motion ?? undefined}>
      {/* A box never closes past its own padding: rows bring theirs one level further in. */}
      <div>{props.children}</div>
    </div>
  );
}
