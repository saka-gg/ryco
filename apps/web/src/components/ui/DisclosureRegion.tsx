// FILE: DisclosureRegion.tsx
// Purpose: Controlled expand/collapse region using the shared grid-row motion.
// Layer: UI primitive
// Exports: DisclosureRegion
// Depends on: disclosureMotion helpers

import type { ReactNode } from "react";

import {
  DISCLOSURE_INNER_CLASS,
  disclosureContentClassName,
  disclosureShellClassName,
} from "../../lib/disclosureMotion";

export function DisclosureRegion(props: {
  open: boolean;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
  /** The content only unfolds: it does not also drift and fade on its own. */
  still?: boolean;
}) {
  const { open, children, className, contentClassName, still = false } = props;

  return (
    <div
      className={disclosureShellClassName(open, className)}
      aria-hidden={open ? undefined : true}
      inert={!open}
    >
      <div className={DISCLOSURE_INNER_CLASS}>
        <div
          className={still ? contentClassName : disclosureContentClassName(open, contentClassName)}
        >
          {children}
        </div>
      </div>
    </div>
  );
}
