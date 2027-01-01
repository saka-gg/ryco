import { memo } from "react";

import { cn } from "~/lib/utils";
import {
  reasoningTone,
  type ModelTuningSummary,
} from "@ryco/client-runtime/state/composer/modelTuning";
import { RollingText, useTravelDirection } from "./RollingText";
import { SpeedTierIcon, speedToneClassName } from "./SpeedTierIcon";

/**
 * The tuning readout inside the composer's model pill: effort in its tone, a
 * bolt while Fast is on (two for Ultrafast). The context window stays in the picker. Each part
 * rolls in the direction it changed. When Claude Code reports a Fast mode
 * other than the requested one, the bolt is an outline, muted while Fast is paused or refused,
 * and names the notice.
 */
export const ModelTriggerTraits = memo(function ModelTriggerTraits(props: {
  summary: ModelTuningSummary;
}) {
  const { level, speed, speedNotice } = props.summary;
  const tone = reasoningTone(level?.id);
  const levelDirection = useTravelDirection(level?.index ?? -1);
  if (!level && speed === "standard" && !speedNotice) return null;
  return (
    <span className="flex shrink-0 items-center gap-1.5" data-slot="model-trigger-traits">
      {level ? (
        <span
          data-reasoning-tone={tone}
          className="font-medium text-(--reasoning-tone-text) transition-colors"
        >
          <RollingText
            text={level.label}
            direction={levelDirection}
            {...(tone === "ultracode" ? { itemClassName: "reasoning-tone-shimmer" } : {})}
          />
        </span>
      ) : null}
      {speedNotice ? (
        <span
          role="img"
          aria-label={`${speedNotice.label}. ${speedNotice.detail}`}
          title={`${speedNotice.label}. ${speedNotice.detail}`}
          data-fast-mode-notice={speedNotice.kind}
          className={`model-trigger-pop flex shrink-0 ${speedNotice.kind === "external" ? "text-(--fast-mode-tone)" : "text-muted-foreground"}`}
        >
          <SpeedTierIcon tier="fast" className="size-3" />
        </span>
      ) : speed !== "standard" ? (
        <SpeedTierIcon
          key={speed}
          tier={speed}
          filled
          className={cn("model-trigger-pop size-3 shrink-0", speedToneClassName(speed))}
        />
      ) : null}
    </span>
  );
});
