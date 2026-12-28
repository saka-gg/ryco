import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Option, Schema } from "effect";

import { isTailscaleIpv4Address, readTailscaleStatusJson, TAILSCALE_COMMAND } from "./tailscale.ts";

/** A computer of the person's own on their Tailscale network, this one left out. */
export interface TailscaleOwnDevice {
  /** Tailscale's own id of the device. */
  readonly id: string;
  readonly name: string;
  readonly magicDnsName: string | null;
  readonly address: string;
  readonly os: "darwin" | "linux" | "windows";
  readonly online: boolean;
}

export type TailscaleOwnDevices =
  | { readonly state: "running"; readonly devices: ReadonlyArray<TailscaleOwnDevice> }
  /** Installed, but signed out or switched off. */
  | { readonly state: "stopped" }
  | { readonly state: "missing" };

/** Longer than for this machine's own status: a large network lists every device. */
const DEVICES_TIMEOUT_MS = 4_000;
const MAX_DEVICES = 100;

const Device = Schema.Struct({
  ID: Schema.String,
  HostName: Schema.String,
  DNSName: Schema.optional(Schema.String),
  OS: Schema.optional(Schema.String),
  UserID: Schema.Number,
  Tags: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  TailscaleIPs: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  Online: Schema.optional(Schema.Boolean),
  ShareeNode: Schema.optional(Schema.Boolean),
  Expired: Schema.optional(Schema.Boolean),
});
const Status = Schema.fromJsonString(
  Schema.Struct({
    BackendState: Schema.optional(Schema.String),
    Self: Schema.optional(Schema.Unknown),
    Peer: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
  }),
);
const decodeStatus = Schema.decodeUnknownOption(Status);
const decodeDevice = Schema.decodeUnknownOption(Device);

/** Computers only: a phone or a television runs no Ryco to add. */
const COMPUTERS = new Map<string, TailscaleOwnDevice["os"]>([
  ["macos", "darwin"],
  ["linux", "linux"],
  ["windows", "windows"],
]);

/**
 * The person's own computers in `tailscale status --json`: the ones signed in by
 * the same user as this one. Devices others share, and tagged ones, which belong
 * to the network rather than to a person, are left out.
 */
export function parseTailscaleOwnDevices(statusJson: string): TailscaleOwnDevices {
  const status = Option.getOrNull(decodeStatus(statusJson));
  if (status === null) return { state: "missing" };
  const self = Option.getOrNull(decodeDevice(status.Self));
  if (status.BackendState !== "Running" || self === null) return { state: "stopped" };
  if ((self.Tags?.length ?? 0) > 0) return { state: "running", devices: [] };
  const devices: TailscaleOwnDevice[] = [];
  for (const entry of Object.values(status.Peer ?? {})) {
    const device = Option.getOrNull(decodeDevice(entry));
    if (device === null || device.UserID !== self.UserID) continue;
    if (device.ShareeNode === true || (device.Tags?.length ?? 0) > 0) continue;
    const os = COMPUTERS.get((device.OS ?? "").toLowerCase());
    const address = device.TailscaleIPs?.find(isTailscaleIpv4Address);
    if (os === undefined || address === undefined) continue;
    const magicDnsName = (device.DNSName ?? "").replace(/\.$/u, "");
    devices.push({
      id: device.ID,
      name: device.HostName.slice(0, 128) || magicDnsName || address,
      magicDnsName: magicDnsName === "" ? null : magicDnsName,
      address,
      os,
      online: device.Online === true && device.Expired !== true,
    });
    if (devices.length === MAX_DEVICES) break;
  }
  return {
    state: "running",
    devices: devices.toSorted((left, right) => left.name.localeCompare(right.name)),
  };
}

/** The Mac app brings its command inside the app, and puts it on the path only when asked. */
const MAC_APP_COMMAND = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

const read = (command: string): Promise<TailscaleOwnDevices> =>
  Effect.runPromise(
    readTailscaleStatusJson(command, DEVICES_TIMEOUT_MS).pipe(
      Effect.map(parseTailscaleOwnDevices),
      Effect.catch((error) =>
        // It ran and refused: the daemon is not there, or not signed in.
        Effect.succeed<TailscaleOwnDevices>({
          state: error.exitCode === null ? "missing" : "stopped",
        }),
      ),
      Effect.provide(NodeServices.layer),
    ),
  );

export async function readTailscaleOwnDevices(): Promise<TailscaleOwnDevices> {
  const found = await read(TAILSCALE_COMMAND);
  return found.state === "missing" && process.platform === "darwin" ? read(MAC_APP_COMMAND) : found;
}
