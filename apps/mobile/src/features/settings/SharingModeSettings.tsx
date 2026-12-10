import { isFullThreadEntry, setPrivateThreadTag } from "@ryco/client-runtime/state/threads";
import { collectThreadTags, hasThreadTag, threadTagKey } from "@ryco/shared/threadTags";
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";

import { rycoScreenCaptureNative } from "../../platform/appRuntimeNative";
import { updatePreferences, usePreferences } from "../../state/preferencesStore";
import { endSharingSessionIfOff, useSharingModeStore } from "../../state/sharingMode";
import { selectSidebarThreadsAcrossEnvironments, useStore } from "../../state/threadsRuntime";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

const NO_TAGS: ReadonlyArray<string> = [];

/**
 * Sharing mode and the tags it hides on this device (docs/sharing-mode.md). Shown once the
 * preferences have loaded, like the other device switches.
 */
export function SharingModeSettings() {
  const preferences = usePreferences();
  const captured = useSharingModeStore((state) => state.captured);
  const threads = useStore(useShallow(selectSidebarThreadsAcrossEnvironments));
  const privateTags = preferences.privateThreadTags ?? NO_TAGS;
  const tags = useMemo(() => {
    const inUse = collectThreadTags(threads.filter(isFullThreadEntry)).map((usage) => usage.tag);
    return [...inUse, ...privateTags.filter((tag) => !hasThreadTag(inUse, tag))];
  }, [privateTags, threads]);
  const detects = rycoScreenCaptureNative() !== null;

  return (
    <SettingsSection
      title="Sharing mode"
      footer={
        tags.length > 0
          ? "Threads with a switched-on tag leave Home, the Inbox, Search and the Live Activity while sharing mode is on, and their alerts say “Private thread”."
          : "No thread has a tag yet. Tag threads, then choose here which tags to hide."
      }
    >
      <SettingsSwitchRow
        first
        label="Sharing mode"
        detail={
          detects
            ? captured
              ? "On while this iPhone's screen is recorded, mirrored or shared."
              : "Turns on by itself while this iPhone's screen is recorded, mirrored or shared. Turn it on here to hide threads at other times."
            : "This device cannot tell when its screen is shared: turn it on before you share."
        }
        value={preferences.sharingMode === true || captured}
        disabled={captured}
        onValueChange={(sharingMode) => {
          updatePreferences({ sharingMode });
          endSharingSessionIfOff();
        }}
      />
      {tags.map((tag) => (
        <SettingsSwitchRow
          key={threadTagKey(tag)}
          label={`Hide “${tag}”`}
          value={hasThreadTag(privateTags, tag)}
          onValueChange={(hidden) =>
            updatePreferences({
              privateThreadTags: [...setPrivateThreadTag(privateTags, tag, hidden)],
            })
          }
        />
      ))}
    </SettingsSection>
  );
}
