import { settingsHubMessages } from "@ryco/client-runtime/i18n/messages/settingsHub";
import type { NodeConnectionStatus } from "@ryco/client-runtime/state/nodeRoutes";
import type { EnvironmentId } from "@ryco/contracts";
import { NODE_ROUTE_KINDS } from "@ryco/contracts/node-routes";
import { PlusIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";

import { cn } from "~/lib/utils";
import { useTranslation } from "../../../i18n";
import { DeviceIcon } from "../../DeviceIcon";
import { HubChangingText, HubStatusDot } from "../shell/HubMotion";
import { HUB_SURFACE_CLASS_NAME } from "../shell/HubSection";
import {
  bestStatusOfKind,
  lineGeometry,
  lineLabel,
  routeStateLabel,
  type DeviceLineState,
} from "./connections.logic";
import { RouteIcon } from "./RouteIcon";

/** A device this app knows: of the Hub account, or paired with the app directly. */
export interface MapDevice {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly platformOs: string | null;
  readonly state: DeviceLineState;
  /** The ways to a device of the account; null for the others and before there is one. */
  readonly connection: NodeConnectionStatus | null;
  /** How a directly paired device is reached, in place of a way. Null for the account's. */
  readonly paired: string | null;
  /** When an offline device was last there, as a person reads it. */
  readonly lastSeen: string | null;
}

const ROW_HEIGHT = 72;
const ROW_GAP = 12;

/**
 * This computer, the other devices, and a line to each that says the way in use. A line is drawn from what the app knows: nothing is asked of a
 * device to show it.
 */
export function ConnectionMap({
  computer,
  devices,
  selectedId,
  onSelect,
  onAdd,
}: {
  readonly computer: {
    readonly label: string;
    readonly environmentId: EnvironmentId | null;
    readonly onOpen: (() => void) | null;
  };
  readonly devices: ReadonlyArray<MapDevice>;
  readonly selectedId: EnvironmentId | null;
  readonly onSelect: (environmentId: EnvironmentId | null) => void;
  /** Adding another one, as the last end of the lines. */
  readonly onAdd: () => void;
}) {
  const t = useTranslation(settingsHubMessages);
  const linesRef = useRef<HTMLDivElement>(null);
  const width = useWidth(linesRef);
  const { height, lines } = lineGeometry({
    count: devices.length + 1,
    rowHeight: ROW_HEIGHT,
    gap: ROW_GAP,
    width,
  });
  return (
    <div className="@container">
      <div className="grid items-center @2xl:grid-cols-[13rem_minmax(8rem,1fr)_minmax(0,19rem)]">
        <ComputerCard {...computer} />
        <div ref={linesRef} aria-hidden className="relative hidden @2xl:block" style={{ height }}>
          <svg width={width} height={height} className="absolute inset-0 overflow-visible">
            {devices.map((device, index) => (
              <DeviceLine
                key={device.environmentId}
                path={lines[index]!.path}
                state={device.state}
                inUse={device.connection?.inUse ?? null}
                dimmed={selectedId !== null && selectedId !== device.environmentId}
                index={index}
              />
            ))}
            <path
              d={lines[devices.length]!.path}
              fill="none"
              strokeWidth={1.5}
              strokeLinecap="round"
              strokeDasharray="1 7"
              className="stroke-muted-foreground/30"
            />
          </svg>
          {devices.map((device, index) => (
            <LineLabel
              key={device.environmentId}
              device={device}
              top={lines[index]!.labelTop}
              dimmed={selectedId !== null && selectedId !== device.environmentId}
            />
          ))}
        </div>
        <ul
          role="list"
          aria-label={t("devices.others")}
          className="grid"
          style={{ gap: ROW_GAP, gridAutoRows: ROW_HEIGHT }}
        >
          {devices.map((device) => (
            <DeviceRow
              key={device.environmentId}
              device={device}
              selected={selectedId === device.environmentId}
              onSelect={() =>
                onSelect(selectedId === device.environmentId ? null : device.environmentId)
              }
            />
          ))}
          <li className="min-w-0">
            <button
              type="button"
              onClick={onAdd}
              className="group/add flex h-full w-full min-w-0 cursor-pointer items-center gap-3 rounded-[min(var(--radius-xl),0.875rem)] border border-border/80 border-dashed px-4 text-left outline-none transition-colors hover:border-ring/60 hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span
                aria-hidden
                className="flex size-9 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-colors group-hover/add:text-foreground"
              >
                <PlusIcon className="size-4.5" />
              </span>
              <span className="min-w-0">
                <span className="block truncate font-medium text-sm">{t("devices.add")}</span>
                <span className="mt-1 block truncate text-muted-foreground text-xs">
                  {t("devices.addDetail")}
                </span>
              </span>
            </button>
          </li>
        </ul>
      </div>
    </div>
  );
}

/** Where the lines start. It opens this computer's own settings, where there are some. */
function ComputerCard({
  label,
  environmentId,
  onOpen,
}: {
  readonly label: string;
  readonly environmentId: EnvironmentId | null;
  readonly onOpen: (() => void) | null;
}) {
  const t = useTranslation(settingsHubMessages);
  return (
    <button
      type="button"
      disabled={onOpen === null}
      onClick={onOpen ?? undefined}
      className={cn(
        HUB_SURFACE_CLASS_NAME,
        "hub-device-card hub-device-card-live hidden min-w-0 cursor-pointer items-center gap-3 p-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring @2xl:flex",
      )}
    >
      <span
        aria-hidden
        className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted"
      >
        <DeviceIcon environmentId={environmentId} label={label} className="size-4.5" />
      </span>
      <span className="min-w-0">
        <span className="block truncate font-medium text-sm">{label}</span>
        <span className="mt-0.5 block truncate text-muted-foreground text-xs">
          {t("devices.thisComputer")}
        </span>
      </span>
    </button>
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
  const t = useTranslation(settingsHubMessages);
  const { kind, text } = lineLabel(t, device.state, device.connection, device.paired);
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
  const t = useTranslation(settingsHubMessages);
  const { environmentId, label: name, platformOs, state, connection, paired, lastSeen } = device;
  const line = lineLabel(t, state, connection, paired);
  return (
    <li className="min-w-0">
      <button
        type="button"
        aria-pressed={selected}
        aria-label={`${name}: ${line.text}`}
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
            environmentId={environmentId}
            label={name}
            {...(platformOs === null ? {} : { platformOs })}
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
            {name}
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
            <span className="@2xl:hidden">{lastSeen ?? line.text}</span>
            <span className="hidden @2xl:inline">
              {lastSeen ?? t(state === "idle" ? "devices.online" : `line.${state}`)}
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
  const t = useTranslation(settingsHubMessages);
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
          title={`${t(`route.${status.kind}.name`)}: ${routeStateLabel(t, status, connection)}`}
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
