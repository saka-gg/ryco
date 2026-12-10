import {
  formatUsageLimitReset,
  usageLimitNoticePresentation,
} from "@ryco/client-runtime/state/threads";
import type { ModelSelection, ProviderInstanceId } from "@ryco/contracts";
import { GaugeIcon } from "lucide-react";

import type { DraftId } from "../../composerDraftStore";
import { useSettings } from "../../hooks/useSettings";
import { useNewThreadUsageFallbackStore } from "../../newThreadUsageFallbackStore";
import { Button } from "../ui/button";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

/**
 * The composer banner of a fresh draft that opened on another model because its default's
 * account is out of usage. It says what switched and why, offers the default back, and hides
 * once the draft runs on something else (the user picked another model).
 */
export function useNewThreadUsageFallbackBannerItem(input: {
  readonly draftId: DraftId | null;
  readonly activeInstanceId: ProviderInstanceId | null;
  readonly restoreDefault: (draftId: DraftId, selection: ModelSelection) => void;
}): ComposerBannerStackItem | null {
  const { draftId, activeInstanceId, restoreDefault } = input;
  const notice = useNewThreadUsageFallbackStore((store) =>
    draftId === null ? undefined : store.byDraftId[draftId],
  );
  const setNotice = useNewThreadUsageFallbackStore((store) => store.set);
  const warningsEnabled = useSettings((settings) => settings.usageLimitWarnings);
  if (draftId === null || !notice || activeInstanceId !== notice.to.instanceId) return null;
  // A warning, not a stop: the draft sends on the model its picker shows.
  if (usageLimitNoticePresentation("new-thread-fallback", warningsEnabled) === "hidden") {
    return null;
  }
  const resets = notice.resetAt ? ` It resets ${formatUsageLimitReset(notice.resetAt)}.` : "";
  const instead =
    notice.kind === "account"
      ? `This thread uses the same model on another account, ${notice.toLabel}.`
      : `This thread uses ${notice.toLabel} instead.`;
  return {
    id: `new-thread-usage-fallback:${draftId}`,
    variant: "info",
    icon: <GaugeIcon />,
    title: `${notice.fromLabel} is out of usage`,
    description: `${instead}${resets}`,
    actions: (
      <Button
        size="xs"
        variant="outline"
        onClick={() => {
          setNotice(draftId, null);
          restoreDefault(draftId, notice.from);
        }}
      >
        Use {notice.fromLabel} anyway
      </Button>
    ),
    dismissLabel: "Dismiss",
    onDismiss: () => setNotice(draftId, null),
  };
}
