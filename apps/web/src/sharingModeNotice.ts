import { toastManager } from "./components/ui/toast";
import { getClientSettingsSnapshot } from "./hooks/clientSettingsStore";
import { toggleSharingMode } from "./sharingMode";

/**
 * Turns sharing mode's manual toggle over and says what changed (palette and shortcut). Its own
 * module so the shell's shortcut listener loads it on first use (docs/sharing-mode.md).
 */
export function toggleSharingModeWithNotice(): void {
  const on = toggleSharingMode();
  const privateTagCount = getClientSettingsSnapshot().privateThreadTags.length;
  // Repeated toggles replace the note instead of stacking copies.
  toastManager.add({
    id: "sharing-mode",
    type: "info",
    title: on ? "Sharing mode on" : "Sharing mode off",
    description: on
      ? privateTagCount > 0
        ? "Threads with a tag you hide while sharing are hidden."
        : "No tag is hidden while sharing yet. Choose tags in Settings → Inbox."
      : "Every thread shows again.",
  });
}
