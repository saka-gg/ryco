import { isFullThreadEntry, setPrivateThreadTag } from "@ryco/client-runtime/state/threads";
import { collectThreadTags, hasThreadTag, threadTagKey } from "@ryco/shared/threadTags";
import { CheckIcon } from "lucide-react";
import { useMemo } from "react";

import { useAppPreferencesLabel } from "../../deviceName";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { setSharingMode, useSharingModeStore } from "../../sharingMode";
import { selectSidebarThreadsAcrossEnvironments, useStore } from "../../store";
import { Switch } from "../ui/switch";
import { Toggle } from "../ui/toggle";
import { SettingsRow, SettingsSection } from "./settingsLayout";

/**
 * Sharing mode and the tags it hides (docs/sharing-mode.md). Both are this app's: another
 * device shares its own screen and keeps its own list.
 */
export function SharingModeSettings() {
  const scope = useAppPreferencesLabel();
  const manual = useSharingModeStore((state) => state.manual);
  const privateTags = useSettings((settings) => settings.privateThreadTags);
  const { updateSettings } = useUpdateSettings();
  const threads = useStore(selectSidebarThreadsAcrossEnvironments);
  // Tags in use, most used first, then private tags no thread carries now.
  const tags = useMemo(() => {
    const inUse = collectThreadTags(threads.filter(isFullThreadEntry)).map((usage) => usage.tag);
    return [...inUse, ...privateTags.filter((tag) => !hasThreadTag(inUse, tag))];
  }, [privateTags, threads]);

  return (
    <SettingsSection title="Sharing mode">
      <SettingsRow
        title="Sharing mode"
        description="Turn this on before you share or record your screen. Temporary chats and threads with a tag below leave the sidebar, the Inbox, the command palette and search, and their titles leave notifications. A browser or this app cannot tell when the screen is shared, so it stays on until you turn it off. Shortcut and command palette: Turn sharing mode on or off."
        scope={scope}
        control={
          <Switch
            checked={manual}
            onCheckedChange={(checked) => setSharingMode(Boolean(checked))}
            aria-label="Sharing mode"
          />
        }
      />
      <SettingsRow
        title="Hide while sharing"
        description={
          tags.length > 0
            ? "Threads with a chosen tag are hidden while sharing mode is on."
            : "No thread has a tag yet. Tag threads from their menu, then choose the tags to hide here."
        }
        scope={scope}
      >
        {tags.length > 0 ? (
          <div className="flex flex-wrap gap-1.5 pt-2" role="group" aria-label="Hide while sharing">
            {tags.map((tag) => {
              const hidden = hasThreadTag(privateTags, tag);
              return (
                <Toggle
                  key={threadTagKey(tag)}
                  size="xs"
                  variant="outline"
                  className="max-w-full px-2 text-xs"
                  pressed={hidden}
                  onPressedChange={(pressed) =>
                    updateSettings({
                      privateThreadTags: [...setPrivateThreadTag(privateTags, tag, pressed)],
                    })
                  }
                >
                  {hidden ? <CheckIcon aria-hidden className="size-3" /> : null}
                  <span className="truncate">{tag}</span>
                </Toggle>
              );
            })}
          </div>
        ) : null}
      </SettingsRow>
    </SettingsSection>
  );
}
