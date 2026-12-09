import { formatDictationElapsed } from "@ryco/client-runtime/dictation";
import { CheckIcon, MicIcon, XIcon } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { useSettings } from "../../hooks/useSettings";
import { useSettingsDialogStore } from "../../settingsDialogStore";
import type { WebComposerDictation } from "../../speech/useComposerDictation";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const METER_BARS = 12;

/** Bars drawn from the level history in animation frames, outside React renders. */
function LevelMeter({ levels }: { levels: WebComposerDictation["levels"] }) {
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let frame = 0;
    const draw = () => {
      const bars = container.current?.children;
      if (bars) {
        const samples = levels.current;
        for (let index = 0; index < bars.length; index++) {
          const level = samples[samples.length - METER_BARS + index] ?? 0;
          const bar = bars[index] as HTMLElement;
          bar.style.transform = `scaleY(${0.12 + level * 0.88})`;
          bar.style.opacity = String(0.35 + level * 0.65);
        }
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [levels]);
  return (
    <div ref={container} aria-hidden className="flex h-4 items-center gap-[2px]">
      {Array.from({ length: METER_BARS }, (_, index) => (
        <span
          key={index}
          className="h-4 w-[2px] origin-center rounded-full bg-foreground transition-transform duration-75"
          style={{ transform: "scaleY(0.12)" }}
        />
      ))}
    </div>
  );
}

function Elapsed({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  return (
    <span className="min-w-8 text-xs tabular-nums text-muted-foreground">
      {formatDictationElapsed((now - startedAt) / 1000)}
    </span>
  );
}

/**
 * The composer's dictation control: a microphone button that turns into
 * cancel · level meter and time · finish while listening, a spinner while the
 * recording is transcribed, and the error with its fix when one occurs.
 */
export const ComposerDictationControl = memo(function ComposerDictationControl({
  dictation,
  disabled,
}: {
  dictation: WebComposerDictation;
  disabled?: boolean;
}) {
  const source = useSettings((settings) => settings.dictationSource);
  const openSettings = useSettingsDialogStore((store) => store.openSettings);
  const { snapshot, controller } = dictation;
  const { state } = snapshot;

  // Escape cancels a recording, wherever focus is.
  useEffect(() => {
    if (!dictation.active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      controller.cancel();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [controller, dictation.active]);

  if (source === "off" && !dictation.active && state.phase !== "error") return null;

  if (state.phase === "error") {
    const fix =
      state.errorAction === "voice-settings"
        ? { label: "Voice settings", run: () => openSettings("chat") }
        : state.errorAction === "settings" && window.desktopBridge?.speech
          ? {
              label: "Open settings",
              run: () => void window.desktopBridge?.speech?.openMicrophoneSettings(),
            }
          : null;
    return (
      <div
        role="alert"
        className="flex min-w-0 max-w-80 items-center gap-1.5 rounded-md border border-destructive/30 bg-destructive/8 py-0.5 pr-0.5 pl-2 text-xs text-destructive-foreground"
      >
        <span className="min-w-0 truncate" title={state.error ?? undefined}>
          {state.error}
        </span>
        {fix ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => {
              controller.dismissError();
              fix.run();
            }}
          >
            {fix.label}
          </Button>
        ) : null}
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label="Dismiss"
          onClick={controller.dismissError}
        >
          <XIcon />
        </Button>
      </div>
    );
  }

  if (state.phase === "idle") {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label="Dictate"
              disabled={disabled}
              // Keep the editor's caret: dictation lands where it is.
              onPointerDown={(event) => event.preventDefault()}
              onClick={controller.start}
            />
          }
        >
          <MicIcon />
        </TooltipTrigger>
        <TooltipPopup>
          <p>Dictate</p>
        </TooltipPopup>
      </Tooltip>
    );
  }

  return (
    <div
      className={cn(
        "flex items-center gap-1.5 rounded-md border border-border/60 bg-background/60 p-0.5",
      )}
      data-dictation-phase={state.phase}
    >
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        aria-label="Cancel dictation"
        onPointerDown={(event) => event.preventDefault()}
        onClick={controller.cancel}
      >
        <XIcon />
      </Button>
      {state.phase === "listening" && snapshot.startedAt !== null ? (
        <>
          <LevelMeter levels={dictation.levels} />
          <Elapsed startedAt={snapshot.startedAt} />
        </>
      ) : (
        <span className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
          <Spinner className="size-3.5" />
          {state.phase === "finishing" ? "Transcribing…" : "Starting…"}
        </span>
      )}
      <Button
        type="button"
        size="icon-xs"
        variant="default"
        aria-label="Finish dictation"
        disabled={state.phase !== "listening"}
        onPointerDown={(event) => event.preventDefault()}
        onClick={controller.finish}
      >
        <CheckIcon />
      </Button>
    </div>
  );
});
