// FILE: Disclosure.tsx
// Purpose: The rotating chevron and the expand/collapse region of a disclosure.
// Layer: UI primitive
// Exports: DisclosureChevron, DisclosureRegion
// Depends on: disclosureMotion helpers

import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import {
  DISCLOSURE_INNER_CLASS,
  disclosureChevronClassName,
  disclosureContentClassName,
  disclosureShellClassName,
} from "../../lib/disclosureMotion";

/** Shared rotating chevron for collapsible headers. */
export function DisclosureChevron(props: { open: boolean; className?: string | undefined }) {
  const { open, className } = props;

  return (
    <ChevronRightIcon aria-hidden="true" className={disclosureChevronClassName(open, className)} />
  );
}

/** Controlled expand/collapse region using the shared grid-row motion. */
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
