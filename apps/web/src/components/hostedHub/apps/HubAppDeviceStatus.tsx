import { EnvironmentId } from "@ryco/contracts";
import type { HubAppNode } from "@ryco/contracts/hub-apps";
import { Loader2Icon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import {
  openHubAppsDeviceSettings,
  useHubAppsNodeSwitch,
} from "../../../hostedHub/hubAppsNodeSwitch";
import { Button } from "../../ui/button";
import {
  Popover,
  PopoverDescription,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
} from "../../ui/popover";

const STATUS_COPY: Readonly<Record<HubAppNode["status"], string>> = {
  on: "Apps on",
  off: "Apps off",
  offline: "Offline",
  unsupported: "Needs an update",
};

/** Whether apps can use the device now, as a word with a dot. */
export function HubAppDeviceStatus({
  status,
  className,
  children,
}: {
  readonly status: HubAppNode["status"];
  readonly className?: string;
  /** Other words for the state, where it can say what to do about it. */
  readonly children?: ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap text-muted-foreground text-xs",
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          "size-1.5 shrink-0 rounded-full transition-colors",
          status === "on"
            ? "bg-success"
            : status === "unsupported"
              ? "bg-warning"
              : "bg-muted-foreground/40",
        )}
      />
      <span className="truncate">{children ?? STATUS_COPY[status]}</span>
    </span>
  );
}

/**
 * A device's apps state with the one thing that can be done about it: Turn on,
 * for the device's owner, while it is reachable. Everyone else reads who can,
 * and a device whose Ryco is too old says that instead of offering a switch it
 * does not have.
 */
export function HubAppDeviceSwitch({
  node,
  className,
}: {
  readonly node: HubAppNode;
  readonly className?: string;
}) {
  const offered = node.status === "off" && node.role === "owner";
  return (
    <span className={cn("flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1", className)}>
      {node.status === "unsupported" ? (
        <HubAppDeviceStatus status="unsupported">Update Ryco on {node.label}</HubAppDeviceStatus>
      ) : (
        <HubAppDeviceStatus status={node.status} />
      )}
      {offered ? <TurnOnButton node={node} /> : null}
      {node.status === "off" && node.role !== "owner" ? (
        <span className="text-muted-foreground text-xs">Its owner can turn them on.</span>
      ) : null}
    </span>
  );
}

/**
 * Turn on, with one more press: it lets software outside Ryco start agents on
 * the device, so what that means is said at the button, about this device.
 */
function TurnOnButton({ node }: { readonly node: HubAppNode }) {
  const [asking, setAsking] = useState(false);
  const { pending, error, turnOn } = useHubAppsNodeSwitch({
    environmentId: EnvironmentId.make(node.environmentId),
    label: node.label,
  });
  return (
    <>
      <Popover open={asking} onOpenChange={setAsking}>
        <PopoverTrigger
          render={
            <Button
              size="xs"
              variant="outline"
              disabled={pending}
              // The visible words lead, so voice control finds them.
              aria-label={`${pending ? "Turning on" : "Turn on"} connected apps on ${node.label}`}
            />
          }
        >
          {pending ? (
            <Loader2Icon aria-hidden className="animate-spin motion-reduce:animate-none" />
          ) : null}
          {pending ? "Turning on…" : "Turn on"}
        </PopoverTrigger>
        <PopoverPopup align="end" className="w-80 max-w-[calc(100vw-2rem)]">
          <PopoverTitle className="font-medium text-sm">
            Let connected apps use {node.label}?
          </PopoverTitle>
          <PopoverDescription className="mt-1.5 text-muted-foreground text-xs leading-relaxed">
            They can then start agents there, within the access you gave each of them. This Hub and
            the app's provider can read what passes.
          </PopoverDescription>
          <div className="mt-3.5 flex justify-end gap-2">
            <Button size="xs" variant="ghost" onClick={() => setAsking(false)}>
              Cancel
            </Button>
            <Button
              size="xs"
              onClick={() => {
                setAsking(false);
                turnOn();
              }}
            >
              Turn on
            </Button>
          </div>
        </PopoverPopup>
      </Popover>
      {/* Mounted always, so a failure is announced when it arrives. */}
      <span role="status" className="basis-full text-destructive-foreground text-xs empty:hidden">
        {error ? (
          <>
            {error}{" "}
            <button
              type="button"
              className="rounded-sm text-foreground underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => openHubAppsDeviceSettings(EnvironmentId.make(node.environmentId))}
            >
              Open its settings
            </button>
          </>
        ) : null}
      </span>
    </>
  );
}
