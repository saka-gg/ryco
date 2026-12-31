import { memo } from "react";
import { ArrowRightIcon } from "lucide-react";
import type { ModelSwitchDescription } from "@ryco/client-runtime/state/session";

import {
  TIMELINE_MARK_CLASS_NAME,
  TIMELINE_MARK_STRONG_CLASS_NAME,
  TimelineMarkIcon,
} from "./TimelineMark";

/**
 * The line above the user message where the model or the effort changed within one provider
 * instance. It shows only what changed; the context handoff line covers a switch to another
 * provider instance.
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
      className={TIMELINE_MARK_CLASS_NAME}
      data-model-switch
    >
      <TimelineMarkIcon>
        <ArrowRightIcon />
      </TimelineMarkIcon>
      <span className="min-w-0 truncate" aria-hidden>
        {description.from} to{" "}
        <span className={TIMELINE_MARK_STRONG_CLASS_NAME}>{description.to}</span>
      </span>
    </div>
  );
});
