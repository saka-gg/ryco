import type { NodeRouteKind } from "@ryco/contracts/node-routes";
import { CloudIcon, GlobeIcon, NetworkIcon, WaypointsIcon, type LucideIcon } from "lucide-react";

const ICONS: Readonly<Record<NodeRouteKind, LucideIcon>> = {
  lan: NetworkIcon,
  tailscale: WaypointsIcon,
  public: GlobeIcon,
  hub: CloudIcon,
};

export function RouteIcon({
  kind,
  className,
}: {
  readonly kind: NodeRouteKind;
  readonly className?: string;
}) {
  const Icon = ICONS[kind];
  return <Icon aria-hidden className={className} />;
}
