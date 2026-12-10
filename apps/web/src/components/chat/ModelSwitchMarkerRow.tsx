import { memo } from "react";
import { ArrowRightIcon } from "lucide-react";
import type { ModelSwitchDescription } from "@ryco/client-runtime/state/session";

/**
 * A quiet divider above the user message where the model or the effort changed within one
 * provider instance. It shows only what changed; the context handoff divider covers a switch to
 * another provider instance.
 */
export const ModelSwitchMarkerRow = memo(function ModelSwitchMarkerRow({
  description,
}: {
  description: ModelSwitchDescription;
}) {
  return (
    <div
      role="note"
      aria-label={`Switched from ${description.from} to ${description.to}`}
      title={description.label}
      className="flex w-full min-w-0 max-w-full items-center gap-2 overflow-hidden py-2 sm:gap-3"
      data-model-switch
    >
      <span className="h-px min-w-2 flex-1 bg-border/60" aria-hidden />
      <span
        className="flex min-w-0 max-w-[calc(100%_-_2.5rem)] items-center justify-center gap-x-1.5 text-[11px] leading-4 text-muted-foreground/75"
        aria-hidden
      >
        <span className="min-w-0 truncate">{description.from}</span>
        <ArrowRightIcon className="size-3.5 shrink-0 text-muted-foreground/55" />
        <span className="min-w-0 truncate font-medium text-foreground/85">{description.to}</span>
      </span>
      <span className="h-px min-w-2 flex-1 bg-border/60" aria-hidden />
    </div>
  );
});
