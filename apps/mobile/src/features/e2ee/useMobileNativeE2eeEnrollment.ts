import type { HostedNativeDeviceSecurityStatus } from "@ryco/client-runtime/authorization";
import { useSyncExternalStore } from "react";

import {
  getMobileNativeDeviceSecurityStatus,
  subscribeMobileNativeE2eeEnrollment,
} from "@ryco/mobile-core/hostedHub/e2eeEnrollment";

export function useMobileNativeE2eeEnrollmentStatus(): HostedNativeDeviceSecurityStatus {
  return useSyncExternalStore(
    subscribeMobileNativeE2eeEnrollment,
    getMobileNativeDeviceSecurityStatus,
    getMobileNativeDeviceSecurityStatus,
  );
}
