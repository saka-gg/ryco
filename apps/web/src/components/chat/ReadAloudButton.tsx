import { PauseIcon, PlayIcon, SquareIcon, Volume2Icon } from "lucide-react";
import { memo } from "react";

import {
  readAloudPlayer,
  readAloudSupported,
  toggleReadAloud,
  useReadAloudSnapshot,
} from "../../speech/readAloud";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/**
 * Reads a reply aloud with the system's voices, or stops it. While this reply
 * is being read, a second button pauses and resumes it.
 */
export const ReadAloudButton = memo(function ReadAloudButton({
  messageKey,
  markdown,
  className,
}: {
  messageKey: string;
  markdown: string;
  className?: string;
}) {
  const snapshot = useReadAloudSnapshot();
  if (!readAloudSupported() || markdown.trim().length === 0) return null;
  const reading = snapshot.key === messageKey && snapshot.status !== "idle";
  const label = reading ? "Stop reading" : "Read aloud";
  return (
    <span className="flex items-center gap-1" data-reading={reading ? "true" : undefined}>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={label}
              aria-pressed={reading}
              className={className}
              onClick={() => toggleReadAloud(messageKey, markdown)}
            />
          }
        >
          {reading ? <SquareIcon className="size-3" /> : <Volume2Icon className="size-3" />}
        </TooltipTrigger>
        <TooltipPopup>
          <p>{label}</p>
        </TooltipPopup>
      </Tooltip>
      {reading ? (
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={snapshot.status === "paused" ? "Resume reading" : "Pause reading"}
          className={className}
          onClick={() => {
            const player = readAloudPlayer();
            if (snapshot.status === "paused") player.resume();
            else player.pause();
          }}
        >
          {snapshot.status === "paused" ? (
            <PlayIcon className="size-3" />
          ) : (
            <PauseIcon className="size-3" />
          )}
        </Button>
      ) : null}
    </span>
  );
});
