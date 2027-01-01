import { useLayoutEffect, useState } from "react";

/**
 * `open` for a dialog that mounts on demand, already wanted open. A dialog animates in only when it
 * goes from closed to open, so it commits closed first and opens before the browser paints.
 */
export function useOpenAfterMount(open: boolean): boolean {
  const [mounted, setMounted] = useState(false);
  useLayoutEffect(() => setMounted(true), []);
  return mounted && open;
}
