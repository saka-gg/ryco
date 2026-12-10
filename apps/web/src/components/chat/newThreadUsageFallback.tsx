import {
  newThreadUsageFallbackNotice,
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
 * The composer banner of a fresh draft whose default's account is out of usage. It says until
 * when, what the draft switched to (offering the default back) or is offered instead, and what
 * was skipped; it hides once the draft runs on something else (the user picked another model).
 */
export function useNewThreadUsageFallbackBannerItem(input: {
  readonly draftId: DraftId | null;
  readonly activeInstanceId: ProviderInstanceId | null;
  readonly selectModel: (draftId: DraftId, selection: ModelSelection) => void;
}): ComposerBannerStackItem | null {
  const { draftId, activeInstanceId, selectModel } = input;
  const notice = useNewThreadUsageFallbackStore((store) =>
    draftId === null ? undefined : store.byDraftId[draftId],
  );
  const setNotice = useNewThreadUsageFallbackStore((store) => store.set);
  const warningsEnabled = useSettings((settings) => settings.usageLimitWarnings);
  if (draftId === null || !notice || activeInstanceId !== notice.copy.shownForInstanceId)
    return null;
  // With warnings off only an offer to use another provider still shows: an action the owner
  // chose with "Offer another provider", not a warning (`usageLimitNoticePresentation`).
  if (
    usageLimitNoticePresentation(
      newThreadUsageFallbackNotice(notice.fallback.action),
      warningsEnabled,
    ) === "hidden"
  ) {
    return null;
  }
  const { copy } = notice;
  const action = copy.action;
  return {
    id: `new-thread-usage-fallback:${draftId}`,
    variant: notice.fallback.action === "switched" ? "info" : "warning",
    icon: <GaugeIcon />,
    title: copy.title,
    description: copy.description,
    ...(action
      ? {
          actions: (
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                setNotice(draftId, null);
                selectModel(draftId, action.selection);
              }}
            >
              {action.label}
            </Button>
          ),
        }
      : {}),
    dismissLabel: "Dismiss",
    onDismiss: () => setNotice(draftId, null),
  };
}
