import { MicIcon, XIcon } from "lucide-react";
import { memo, useEffect } from "react";

import { useSettings } from "../../hooks/useSettings";
import { useSettingsDialogStore } from "../../settingsDialogStore";
import type { WebComposerDictation } from "../../speech/useComposerDictation";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/**
 * The microphone of the composer's bottom row, and the error with its fix when one occurs.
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
            <button
              type="button"
              className="composer-tool"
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

  // While it listens, its row stands where the text was: see `composerDeck/DictationRow`.
  return null;
});
