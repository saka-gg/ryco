import { hubAppsMessages } from "@ryco/client-runtime/i18n/messages/hubApps";
import { EnvironmentId } from "@ryco/contracts";
import type { HubAppNode } from "@ryco/contracts/hub-apps";
import { CheckIcon, Loader2Icon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import {
  openHubAppsDeviceSettings,
  useHubAppsNodeSwitch,
} from "../../../hostedHub/hubAppsNodeSwitch";
import { useTranslation } from "../../../i18n";
import { Button } from "../../ui/button";
import {
  Popover,
  PopoverDescription,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
} from "../../ui/popover";
import { HubChangingText, HubStatusDot } from "../shell/HubMotion";

/** Whether apps can use the device now, as a word with a dot. */
function HubAppDeviceStatus({
  node,
  pending,
  offlineLabel,
}: {
  readonly node: HubAppNode;
  /** It is being turned on. */
  readonly pending: boolean;
  readonly offlineLabel: string;
}) {
  const t = useTranslation(hubAppsMessages);
  const { status } = node;
  const words = pending
    ? t("device.turningOn")
    : status === "unsupported"
      ? t("device.update", { device: node.label })
      : status === "on"
        ? t("device.on")
        : status === "off"
          ? t("device.off")
          : offlineLabel;
  return (
    <span className="flex min-w-0 items-center gap-2.5 whitespace-nowrap text-muted-foreground text-xs">
      <HubStatusDot
        live={status === "on"}
        className={cn(
          "size-1.5 transition-colors duration-(--app-motion-duration-pop)",
          status === "on"
            ? "bg-success"
            : status === "unsupported"
              ? "bg-warning"
              : "bg-muted-foreground/40",
        )}
      />
      <HubChangingText text={words} className="truncate" />
    </span>
  );
}

/**
 * A device's apps state with the one thing that can be done about it: Turn on,
 * for the device's owner, while it is reachable. Everyone else reads who can,
 * and a device whose Ryco is too old says that instead of offering a switch it
 * does not have.
 *
 * Turn on takes one more press: it lets software outside Ryco start agents on
 * the device, so what that means is said at the button, about this device. The
 * button then works in place, and a tick stands where it was once it is done.
 */
export function HubAppDeviceSwitch({
  node,
  title,
  offlineLabel,
  className,
}: {
  readonly node: HubAppNode;
  /** The device's name above its state, where nothing else names it. */
  readonly title?: ReactNode;
  /** What an offline device's state reads as, where the page says "Offline" already. */
  readonly offlineLabel?: string;
  readonly className?: string;
}) {
  const t = useTranslation(hubAppsMessages);
  const { pending, error, turnOn } = useHubAppsNodeSwitch({
    environmentId: EnvironmentId.make(node.environmentId),
    label: node.label,
    t,
  });
  // It was seen off here and is on now: whoever pressed it sees that it took.
  const [seenStatus, setSeenStatus] = useState(node.status);
  const [justOn, setJustOn] = useState(false);
  if (seenStatus !== node.status) {
    setSeenStatus(node.status);
    setJustOn(seenStatus === "off" && node.status === "on");
  }
  const offered = node.status === "off" && node.role === "owner";
  return (
    <span className={cn("flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1", className)}>
      <span className={cn("min-w-0", title && "flex-1")}>
        {title}
        <HubAppDeviceStatus
          node={node}
          pending={pending}
          offlineLabel={offlineLabel ?? t("device.offline")}
        />
      </span>
      {offered ? (
        <TurnOnButton label={node.label} pending={pending} onTurnOn={turnOn} />
      ) : justOn ? (
        <span
          aria-hidden
          className="hub-done flex h-7 w-6 shrink-0 items-center justify-center text-success sm:h-6"
          onAnimationEnd={() => setJustOn(false)}
        >
          <CheckIcon className="size-4" />
        </span>
      ) : null}
      {node.status === "off" && node.role !== "owner" ? (
        <span className="text-muted-foreground text-xs">{t("device.ownerOnly")}</span>
      ) : null}
      {/* Mounted always, so a failure is announced when it arrives. */}
      <span
        role="status"
        className="basis-full whitespace-normal text-destructive-foreground text-xs empty:hidden"
      >
        {error && offered ? (
          <>
            {error}{" "}
            <button
              type="button"
              className="rounded-sm text-foreground underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => openHubAppsDeviceSettings(EnvironmentId.make(node.environmentId))}
            >
              {t("device.openSettings")}
            </button>
          </>
        ) : null}
      </span>
    </span>
  );
}

function TurnOnButton({
  label,
  pending,
  onTurnOn,
}: {
  readonly label: string;
  readonly pending: boolean;
  readonly onTurnOn: () => void;
}) {
  const t = useTranslation(hubAppsMessages);
  const [asking, setAsking] = useState(false);
  return (
    <Popover open={asking} onOpenChange={setAsking}>
      <PopoverTrigger
        render={
          <Button
            size="xs"
            variant="outline"
            disabled={pending}
            aria-label={t(pending ? "device.turningOnLabel" : "device.turnOnLabel", {
              device: label,
            })}
          />
        }
      >
        <PendingLabel pending={pending}>{t("device.turnOn")}</PendingLabel>
      </PopoverTrigger>
      <PopoverPopup align="end" className="w-80 max-w-[calc(100vw-2rem)]">
        <PopoverTitle className="font-medium text-sm">
          {t("device.askTitle", { device: label })}
        </PopoverTitle>
        <PopoverDescription className="mt-1.5 text-muted-foreground text-xs leading-relaxed">
          {t("device.ask")}
        </PopoverDescription>
        <div className="mt-3.5 flex justify-end gap-2">
          <Button size="xs" variant="ghost" onClick={() => setAsking(false)}>
            {t("common.cancel")}
          </Button>
          <Button
            size="xs"
            onClick={() => {
              setAsking(false);
              onTurnOn();
            }}
          >
            {t("device.turnOn")}
          </Button>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

/** A button's words, giving way to a spinner in the same space: the button never changes size. */
export function PendingLabel({
  pending,
  children,
}: {
  readonly pending: boolean;
  readonly children: ReactNode;
}) {
  return (
    <span className="relative inline-flex items-center justify-center gap-2">
      <span
        className={cn(
          "inline-flex items-center gap-2 transition-opacity duration-(--app-motion-duration-chip)",
          pending && "opacity-0",
        )}
      >
        {children}
      </span>
      {pending ? (
        <span aria-hidden className="absolute inset-0 flex items-center justify-center">
          <Loader2Icon className="mx-0 animate-spin motion-reduce:animate-none" />
        </span>
      ) : null}
    </span>
  );
}
