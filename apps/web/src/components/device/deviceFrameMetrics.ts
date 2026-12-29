import type { DeviceDescriptor } from "@ryco/contracts";

import { CHASSIS_SPECS } from "./deviceChassis";
import { deviceKindFor, RESOLUTION_SCALE } from "./DeviceFrame";

/** The pixel size the chassis is drawn for, from discovery geometry or the stream. */
export function deviceFrameMetrics(
  device: DeviceDescriptor,
  dimensions?: { readonly width: number; readonly height: number } | null,
) {
  const kind = deviceKindFor(device);
  const scale = device.geometry?.scale ?? RESOLUTION_SCALE[kind];
  const pixelWidth = device.geometry
    ? Math.round(device.geometry.pointWidth * scale)
    : dimensions?.width;
  const pixelHeight = device.geometry
    ? Math.round(device.geometry.pointHeight * scale)
    : dimensions?.height;
  // A floating viewer follows the actual framebuffer, including Android
  // streams that rotate before the inventory geometry catches up.
  const aspect =
    dimensions && dimensions.width > 0 && dimensions.height > 0
      ? dimensions.width / dimensions.height
      : (pixelWidth ?? CHASSIS_SPECS[kind].pixelW) / (pixelHeight ?? CHASSIS_SPECS[kind].pixelH);
  const orientation = device.orientation ?? "portrait";
  const sideways = orientation === "landscape-left" || orientation === "landscape-right";
  const screenAspect = sideways ? 1 / aspect : aspect;
  return { kind, pixelWidth, pixelHeight, screenAspect };
}
