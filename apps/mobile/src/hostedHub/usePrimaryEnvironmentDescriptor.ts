import type { ExecutionEnvironmentDescriptor } from "@ryco/contracts";
import {
  readPrimaryEnvironmentDescriptor,
  subscribePrimaryEnvironmentDescriptor,
} from "@ryco/mobile-core/hostedHub/primaryEnvironment";
import { useSyncExternalStore } from "react";

export function usePrimaryEnvironmentDescriptor(): ExecutionEnvironmentDescriptor | null {
  return useSyncExternalStore(
    subscribePrimaryEnvironmentDescriptor,
    readPrimaryEnvironmentDescriptor,
    () => null,
  );
}
