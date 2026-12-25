import type { RycoWidgetsNativeModule } from "@ryco/mobile-core/features/widgets/model/widgetsNative";
import { requireOptionalNativeModule } from "expo";

export type { RycoWidgetsNativeModule };

let mobileModule: RycoWidgetsNativeModule | null | undefined;

/**
 * This build's widgets module, or null where there are no widgets: on
 * Android, in Personal Team builds (no extension, no App Group), and in
 * binaries older than the module.
 */
export function rycoWidgetsNative(): RycoWidgetsNativeModule | null {
  if (mobileModule === undefined) {
    const native = requireOptionalNativeModule<RycoWidgetsNativeModule>("RycoWidgets");
    mobileModule = native !== null && native.isAvailable() ? native : null;
  }
  return mobileModule;
}
