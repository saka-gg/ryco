import type { NodeConnectionStatus } from "@ryco/client-runtime/state/nodeRoutes";
import { NODE_ROUTE_KINDS } from "@ryco/contracts/node-routes";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";

import { cn } from "~/lib/utils";
import type { HostedHubNode } from "../../../hostedHub/types";
import { DeviceIcon } from "../../DeviceIcon";
import { HubChangingText, HubStatusDot } from "../shell/HubMotion";
import { HUB_SURFACE_CLASS_NAME } from "../shell/HubSection";
import {
  bestStatusOfKind,
  lineGeometry,
  lineLabel,
  ROUTE_NAMES,
  routeStateLabel,
  type DeviceLineState,
} from "./connections.logic";
import { RouteIcon } from "./RouteIcon";

export interface MapDevice {
  readonly node: HostedHubNode;
  readonly state: DeviceLineState;
  readonly connection: NodeConnectionStatus | null;
}

const ROW_HEIGHT = 72;
const ROW_GAP = 12;

/**
 * This computer, the account's other devices, and a line to each that says the
 * way in use. A line is drawn from what the app knows: nothing is asked of a
 * device to show it.
 */
export function ConnectionMap({
  computer,
  devices,
  selectedId,
  onSelect,
}: {
  readonly computer: { readonly label: string; readonly node: HostedHubNode | null };
  readonly devices: ReadonlyArray<MapDevice>;
  readonly selectedId: string | null;
  readonly onSelect: (nodeId: string | null) => void;
}) {
  const linesRef = useRef<HTMLDivElement>(null);
  const width = useWidth(linesRef);
  const { height, lines } = lineGeometry({
    count: devices.length,
    rowHeight: ROW_HEIGHT,
    gap: ROW_GAP,
    width,
  });
  const connected = devices.filter((device) => device.state === "connected").length;
  return (
    <div className="@container">
      <div className="grid items-center @3xl:grid-cols-[14rem_minmax(8rem,1fr)_minmax(0,22rem)]">
        <div className={cn(HUB_SURFACE_CLASS_NAME, "hidden items-center gap-3 p-4 @3xl:flex")}>
          <span
            aria-hidden
            className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted"
          >
            <DeviceIcon
              environmentId={computer.node?.environmentId ?? null}
              label={computer.label}
              className="size-5"
            />
          </span>
          <div className="min-w-0">
            <p className="truncate font-medium text-sm">{computer.label}</p>
            <p className="mt-0.5 truncate text-muted-foreground text-xs">
              This computer · {connected} connected
            </p>
          </div>
        </div>
        <div ref={linesRef} aria-hidden className="relative hidden @3xl:block" style={{ height }}>
          <svg width={width} height={height} className="absolute inset-0 overflow-visible">
            {devices.map((device, index) => (
              <DeviceLine
                key={device.node.id}
                path={lines[index]!.path}
                state={device.state}
                inUse={device.connection?.inUse ?? null}
                dimmed={selectedId !== null && selectedId !== device.node.id}
                index={index}
              />
            ))}
          </svg>
          {devices.map((device, index) => (
            <LineLabel
              key={device.node.id}
              device={device}
              top={lines[index]!.labelTop}
              dimmed={selectedId !== null && selectedId !== device.node.id}
            />
          ))}
        </div>
        <ul
          role="list"
          aria-label="Your other devices"
          className="grid"
          style={{ gap: ROW_GAP, gridAutoRows: ROW_HEIGHT }}
        >
          {devices.map((device) => (
            <DeviceRow
              key={device.node.id}
              device={device}
              selected={selectedId === device.node.id}
              onSelect={() => onSelect(selectedId === device.node.id ? null : device.node.id)}
            />
          ))}
        </ul>
      </div>
    </div>
  );
}

function DeviceLine({
  path,
  state,
  inUse,
  dimmed,
  index,
}: {
  readonly path: string;
  readonly state: DeviceLineState;
  readonly inUse: string | null;
  readonly dimmed: boolean;
  readonly index: number;
}) {
  return (
    <g
      className={cn(
        "transition-opacity duration-(--app-motion-duration-pop)",
        dimmed && "opacity-30",
      )}
    >
      <path
        d={path}
        fill="none"
        strokeWidth={state === "connected" ? 2 : 1.5}
        strokeLinecap="round"
        className={cn(
          "transition-[stroke] duration-(--app-motion-duration-pane)",
          state === "connected"
            ? "stroke-success/70"
            : state === "connecting"
              ? "hub-line-connecting stroke-warning/80"
              : "stroke-muted-foreground/35",
        )}
        strokeDasharray={state === "connected" ? undefined : state === "connecting" ? "2 6" : "4 6"}
      />
      {state === "connected" ? (
        // One light along the line when the connection comes up or takes another way.
        <path
          key={inUse}
          d={path}
          fill="none"
          pathLength={1}
          strokeWidth={3}
          strokeLinecap="round"
          className="hub-line-pulse stroke-success"
          style={{ animationDelay: `${String(index * 90)}ms` }}
        />
      ) : null}
    </g>
  );
}

function LineLabel({
  device,
  top,
  dimmed,
}: {
  readonly device: MapDevice;
  readonly top: number;
  readonly dimmed: boolean;
}) {
  const { kind, text } = lineLabel(device.state, device.connection);
  return (
    <span
      className={cn(
        // Opaque, so its line never shows through: only what it says fades.
        "-translate-x-1/2 -translate-y-1/2 absolute left-1/2 flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full border border-border/80 bg-background px-2.5 text-xs tabular-nums *:transition-opacity *:duration-(--app-motion-duration-pop)",
        device.state === "connected" ? "text-foreground" : "text-muted-foreground",
        dimmed && "*:opacity-40",
      )}
      style={{ top }}
    >
      {kind === null ? null : (
        <RouteIcon kind={kind} className="size-3.5 text-success-foreground" />
      )}
      <HubChangingText text={text} />
    </span>
  );
}

function DeviceRow({
  device,
  selected,
  onSelect,
}: {
  readonly device: MapDevice;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const { node, state, connection } = device;
  const label = lineLabel(state, connection);
  return (
    <li className="min-w-0">
      <button
        type="button"
        aria-pressed={selected}
        aria-label={`${node.label}: ${label.text}`}
        onClick={onSelect}
        className={cn(
          HUB_SURFACE_CLASS_NAME,
          "hub-device-card hub-device-card-live flex h-full w-full min-w-0 cursor-pointer items-center gap-3 px-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring",
          selected && "border-foreground/30",
        )}
      >
        <span
          aria-hidden
          className={cn(
            "flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted",
            state === "offline" && "text-muted-foreground",
          )}
        >
          <DeviceIcon
            environmentId={node.environmentId}
            label={node.label}
            platformOs={node.platformOs}
            className="size-4.5"
          />
        </span>
        <span className="min-w-0 flex-1">
          <span
            className={cn(
              "block truncate font-medium text-sm",
              state === "offline" && "text-muted-foreground",
            )}
          >
            {node.label}
          </span>
          <span className="mt-1 flex items-center gap-2 text-muted-foreground text-xs">
            <HubStatusDot
              live={state === "connected"}
              className={cn(
                "size-1.5",
                state === "connected"
                  ? "bg-success"
                  : state === "connecting"
                    ? "bg-warning"
                    : "bg-muted-foreground/40",
              )}
            />
            {/* The line says it where there is one. */}
            <span className="@3xl:hidden">{label.text}</span>
            <span className="hidden @3xl:inline">
              {state === "connected"
                ? "Connected"
                : state === "connecting"
                  ? "Connecting"
                  : state === "offline"
                    ? "Offline"
                    : "Online"}
            </span>
          </span>
        </span>
        <KnownWays connection={connection} />
      </button>
    </li>
  );
}

/** Every way the device offers, the one in use in colour and one that does not answer faded. */
function KnownWays({ connection }: { readonly connection: NodeConnectionStatus | null }) {
  if (connection === null) return null;
  const known = NODE_ROUTE_KINDS.flatMap((kind) => {
    const status = bestStatusOfKind(connection.routes, kind);
    return status === null ? [] : [status];
  });
  if (known.length < 2) return null;
  return (
    <span aria-hidden className="flex shrink-0 items-center gap-1.5">
      {known.map((status) => (
        <span
          key={status.kind}
          title={`${ROUTE_NAMES[status.kind].name}: ${routeStateLabel(status, connection)}`}
        >
          <RouteIcon
            kind={status.kind}
            className={cn(
              "size-3.5 transition-colors",
              status.state === "in-use"
                ? "text-success-foreground"
                : status.state === "available"
                  ? "text-foreground/70"
                  : "text-muted-foreground/35",
            )}
          />
        </span>
      ))}
    </span>
  );
}

function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const read = () => setWidth(element.clientWidth);
    read();
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}
