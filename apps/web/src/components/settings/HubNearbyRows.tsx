import { settingsAccountMessages } from "@ryco/client-runtime/i18n/messages/settingsAccount";
import type { HubNearbyAction, HubNearbyRequest, HubNearbyState } from "@ryco/contracts";
import { useEffect, useRef, useState } from "react";

import { actOnHubNearby, fetchHubNearby } from "../../environments/primary/nearbyAdding";
import { useRelativeTimeTick } from "../../hooks/useRelativeTimeTick";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { useTranslation } from "../../i18n";
import { createVisibilityAwarePoller } from "../../lib/visibilityPolling";
import { webAppLifecycle } from "../../platform/appLifecycle";
import { AnimatedHeight } from "../AnimatedHeight";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";

/** While it can be found somebody may ask at any moment; otherwise only the account can change. */
const FINDABLE_POLL_MS = 1_500;
const IDLE_POLL_MS = 10_000;

/**
 * Being added from another device (docs/adding-devices.md): this computer has
 * no account, an app on the same network finds it, and the person here agrees
 * after a look at the code both show. Nothing to see once it has an account.
 */
export function HubNearbyRows({
  onAdding,
}: {
  /** While a device here is being added this way, its Hub code is nobody's to compare. */
  readonly onAdding: (adding: boolean) => void;
}) {
  const t = useTranslation(settingsAccountMessages);
  const [state, setState] = useState<HubNearbyState | null>(null);
  const [failed, setFailed] = useState(false);
  const findableRef = useRef(false);
  const allowed = useSettings((settings) => settings.nearbyDiscovery);
  const { updateSettings } = useUpdateSettings();
  const nowMs = useRelativeTimeTick(1_000);

  const show = (next: HubNearbyState) => {
    findableRef.current = next.findable;
    setState(next);
  };
  useEffect(() => {
    let current = true;
    const poller = createVisibilityAwarePoller({
      lifecycle: webAppLifecycle,
      run: async () => {
        const next = await fetchHubNearby().catch(() => null);
        if (!current || next === null) return;
        findableRef.current = next.findable;
        setState(next);
      },
      resolveDelayMs: () => (findableRef.current ? FINDABLE_POLL_MS : IDLE_POLL_MS),
      runImmediately: true,
    });
    return () => {
      current = false;
      poller.stop();
    };
    // Read again at once when the setting changed.
  }, [allowed]);

  const adding = state?.request !== null && state?.request !== undefined;
  useEffect(() => onAdding(adding), [adding, onAdding]);

  const act = async (action: HubNearbyAction) => {
    setFailed(false);
    try {
      show(await actOnHubNearby(action));
    } catch {
      setFailed(true);
    }
  };

  const added = state?.request?.state === "added";
  if (state === null || (!added && !["available", "off"].includes(state.availability))) return null;
  const minutes =
    state.until === null ? 0 : Math.max(1, Math.round((Date.parse(state.until) - nowMs) / 60_000));
  return (
    <>
      {state.availability === "available" || added ? (
        <SettingsRow
          title={t("nearby.title")}
          description={t("nearby.description")}
          status={
            failed ? (
              <span className="text-destructive">{t("nearby.failed")}</span>
            ) : state.findable && state.request === null ? (
              <span className="flex items-center gap-1.5">
                <span
                  aria-hidden
                  className="inline-block size-2 shrink-0 rounded-full bg-success"
                />
                {state.until === null
                  ? t("nearby.findable")
                  : t("nearby.findableFor", { minutes: String(minutes) })}
              </span>
            ) : null
          }
          control={
            added || state.request !== null ? null : state.findable ? (
              state.until === null ? null : (
                <Button size="xs" variant="outline" onClick={() => void act({ action: "close" })}>
                  {t("nearby.stop")}
                </Button>
              )
            ) : (
              <Button size="xs" variant="outline" onClick={() => void act({ action: "open" })}>
                {t("nearby.open")}
              </Button>
            )
          }
        >
          {/* The row's own gap comes with what it shows, so nothing leaves none. */}
          <div className="-mt-3">
            <AnimatedHeight>
              {state.request === null ? null : (
                <div className="pt-3">
                  <NearbyRequest
                    request={state.request}
                    onAnswer={(accept) =>
                      void act({ action: "answer", requestId: state.request!.id, accept })
                    }
                    onStop={() => void act({ action: "close" })}
                  />
                </div>
              )}
            </AnimatedHeight>
          </div>
        </SettingsRow>
      ) : null}
      {added ? null : (
        <SettingsRow
          title={t("nearby.allowTitle")}
          description={t("nearby.allowDescription")}
          control={
            <Switch
              checked={allowed}
              aria-label={t("nearby.allowTitle")}
              onCheckedChange={(nearbyDiscovery) => updateSettings({ nearbyDiscovery })}
            />
          }
        />
      )}
    </>
  );
}

function NearbyRequest({
  request,
  onAnswer,
  onStop,
}: {
  readonly request: HubNearbyRequest;
  readonly onAnswer: (accept: boolean) => void;
  readonly onStop: () => void;
}) {
  const t = useTranslation(settingsAccountMessages);
  return (
    <div className="pb-3.5">
      <div className="rounded-[min(var(--radius-lg),0.625rem)] bg-muted/40 p-4" role="status">
        <p className="text-sm">
          {t(`nearby.request.${request.state}`, { name: request.name, address: request.address })}
        </p>
        {request.state === "added" || request.state === "failed" ? null : (
          <p
            aria-label={request.code.split("").join(" ")}
            className="mt-3 font-medium font-mono text-2xl tabular-nums tracking-[0.12em]"
          >
            {`${request.code.slice(0, 3)} ${request.code.slice(3)}`}
          </p>
        )}
        {request.state === "asking" ? (
          <>
            <p className="mt-3 text-muted-foreground text-xs leading-relaxed">
              {t("nearby.compare")}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" onClick={() => onAnswer(true)}>
                {t("nearby.agree")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => onAnswer(false)}>
                {t("nearby.refuse")}
              </Button>
            </div>
          </>
        ) : request.state === "added" ? null : (
          <Button className="mt-3" size="sm" variant="ghost" onClick={onStop}>
            {t("nearby.stop")}
          </Button>
        )}
      </div>
    </div>
  );
}
