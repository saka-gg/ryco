import { OfflineReviews } from "../pullRequests/offline/OfflineReviews";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DesktopBridge } from "@ryco/contracts";
import { settingsDataMessages } from "@ryco/client-runtime/i18n/messages/settingsData";

import {
  setDesktopThreadContentCacheEnabled,
  useDesktopThreadContentCacheEnabled,
} from "../../platform/desktopWorkspace";
import { useTranslation } from "../../i18n";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";

/**
 * The desktop toggle for keeping recent conversation text on this device, so
 * they open at once after a restart. The cache itself lives in the Desktop main
 * process, encrypted; turning the row off deletes it.
 */
export function DesktopConversationCacheRow({
  desktopBridge,
}: {
  readonly desktopBridge: Pick<
    DesktopBridge,
    "getDesktopThreadContentCacheEnabled" | "setDesktopThreadContentCacheEnabled"
  >;
}) {
  const t = useTranslation(settingsDataMessages);
  const enabled = useDesktopThreadContentCacheEnabled();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const change = useCallback(
    async (next: boolean) => {
      setSaving(true);
      setError(null);
      try {
        await setDesktopThreadContentCacheEnabled(next);
      } catch {
        if (mountedRef.current) setError(t("cache.changeFailed"));
      } finally {
        if (mountedRef.current) setSaving(false);
      }
    },
    [t],
  );

  // Unknown until the Desktop app answers, and for good when it has no Hub to cache for.
  if (
    !desktopBridge.getDesktopThreadContentCacheEnabled ||
    !desktopBridge.setDesktopThreadContentCacheEnabled ||
    enabled === null
  ) {
    return null;
  }

  return (
    <SettingsRow
      title={t("cache.title")}
      description={t("cache.description")}
      status={
        <>
          {error ? <span className="block text-destructive">{error}</span> : null}
          {enabled && <OfflineReviews />}
        </>
      }
      control={
        <Switch
          checked={enabled}
          disabled={saving}
          onCheckedChange={(checked) => void change(Boolean(checked))}
          aria-label={t("cache.title")}
        />
      }
    />
  );
}
