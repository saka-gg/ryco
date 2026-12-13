import { Loader2Icon } from "lucide-react";
import { cn } from "~/lib/utils";

/**
 * The rotation runs on an HTML wrapper, not on the icon: Chromium cannot animate `transform` on an
 * SVG element on the compositor, so a spinning `<svg>` costs a main-thread style pass on every
 * display frame for as long as it shows. The wrapper spins on the GPU alone.
 */
function Spinner({ className, ...props }: React.ComponentProps<typeof Loader2Icon>) {
  return (
    <span className={cn("inline-flex size-6 shrink-0 animate-spin", className)}>
      <Loader2Icon aria-label="Loading" className="size-full" role="status" {...props} />
    </span>
  );
}

export { Spinner };
