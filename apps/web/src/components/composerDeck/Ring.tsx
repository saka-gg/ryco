// FILE: Ring.tsx
// Purpose: A share of something as a ring: an upload, a plan's steps, the context window.
// Layer: Composer
// Exports: Ring

/** How much of something is used or done, 0 to 1. */
export const Ring = ({ value }: { readonly value: number }) => (
  <svg aria-hidden viewBox="0 0 16 16" className="deck-ring">
    <circle cx="8" cy="8" r="6" />
    <circle
      cx="8"
      cy="8"
      r="6"
      strokeDasharray="37.7"
      strokeDashoffset={37.7 * (1 - Math.min(1, Math.max(0, value)))}
    />
  </svg>
);
