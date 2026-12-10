import type { Translator } from "@ryco/client-runtime/i18n";
import type { settingsUpdatesMessages } from "@ryco/client-runtime/i18n/messages/settingsUpdates";
import type { DesktopUpdateState } from "@ryco/contracts";
import { isNightlyVersion } from "@ryco/shared/desktopFlavor";

/**
 * What the About section says about the update track. Ryco follows stable releases and Ryco
 * Nightly follows nightlies; they are separate apps with separate data, so there is no switch.
 * A stable app still running a nightly version is the in-place nightly Ryco Nightly replaces:
 * it now waits for the next stable release, which installs over it as an ordinary update.
 */
export function describeDesktopUpdateTrack(
  state: Pick<DesktopUpdateState, "channel" | "currentVersion">,
  t: Translator<typeof settingsUpdatesMessages.source>,
): { readonly label: string; readonly description: string } {
  if (state.channel === "nightly") {
    return {
      label: t("track.nightly.label"),
      description: t("track.nightly.description"),
    };
  }
  return {
    label: t("track.stable.label"),
    description: isNightlyVersion(state.currentVersion)
      ? t("track.stableFromNightly.description")
      : t("track.stable.description"),
  };
}
