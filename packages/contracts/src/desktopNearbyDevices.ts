/**
 * What the desktop app's window learns about computers that could be added to
 * the account, and how it asks one (`DesktopBridge.nearbyDevices`,
 * docs/adding-devices.md). Desktop main looks, talks to the device and keeps its
 * address: the window names a device by the id it was shown with, so it can send
 * main nowhere else.
 *
 * @module desktopNearbyDevices
 */
import * as Schema from "effect/Schema";

import { rejectExcessProperties } from "./baseSchemas.ts";

const call = <const Method extends string, const Fields extends Schema.Struct.Fields>(
  method: Method,
  fields: Fields,
) => Schema.Struct({ method: Schema.Literal(method), ...fields }).pipe(rejectExcessProperties);

export const DesktopNearbyCall = Schema.Union([
  call("scanNetwork", {}),
  call("scanTailscale", {}),
  call("ask", { id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)) }),
  call("answer", {}),
  call("cancel", {}),
]);
export type DesktopNearbyCall = typeof DesktopNearbyCall.Type;

/** A device on the local network that waits to be added. Only its answer says so. */
export interface DesktopNearbyNetworkDevice {
  readonly id: string;
  readonly name: string;
  readonly kind: "app" | "server";
  readonly address: string;
  readonly version: string;
  /** Whether the two versions of Ryco can talk to each other about it. */
  readonly compatibility: "ready" | "device-too-old" | "app-too-old";
}

export interface DesktopNearbyNetworkScan {
  /** `no-network`: this computer has no private address on a real network. */
  readonly state: "ready" | "no-network";
  readonly devices: ReadonlyArray<DesktopNearbyNetworkDevice>;
}

/** One of the person's own computers on their Tailscale network. */
export interface DesktopNearbyTailscaleDevice {
  readonly id: string;
  readonly name: string;
  /** What SSH reaches it by. */
  readonly host: string;
  readonly address: string;
  readonly os: "darwin" | "linux" | "windows";
  readonly online: boolean;
  /** What its Ryco says of itself where anybody may ask; `null` when none answered. */
  readonly ryco: {
    readonly environmentId: string;
    readonly label: string;
    readonly version: string;
  } | null;
}

export interface DesktopNearbyTailscaleScan {
  readonly state: "running" | "stopped" | "missing";
  readonly devices: ReadonlyArray<DesktopNearbyTailscaleDevice>;
}

export type DesktopNearbyFailure =
  | "busy"
  | "declined"
  | "added"
  | "expired"
  | "unreachable"
  | "failed"
  /** The device joins another Hub than the one this app is signed in to. */
  | "other-hub";

/** `code`: the digits the device shows too. `cancelled`: called off, or another one was asked meanwhile. */
export type DesktopNearbyAsk =
  | { readonly ok: true; readonly code: string }
  | { readonly ok: false; readonly failure: DesktopNearbyFailure | "cancelled" };

/** What the person at the device answered: its Hub code, or why there is none. */
export type DesktopNearbyAnswer =
  | { readonly ok: true; readonly deviceCode: string; readonly fingerprint: string }
  | { readonly ok: false; readonly failure: DesktopNearbyFailure | "cancelled" };

export interface DesktopNearbyDevices {
  /** Asks the local network once and gives what answered within about a second. */
  scanNetwork(): Promise<DesktopNearbyNetworkScan>;
  scanTailscale(): Promise<DesktopNearbyTailscaleScan>;
  /** Asks a device of the last scan to be added; an earlier request ends. */
  ask(id: string): Promise<DesktopNearbyAsk>;
  /** Waits until the person at the device has answered the request. */
  answer(): Promise<DesktopNearbyAnswer>;
  cancel(): Promise<void>;
}
