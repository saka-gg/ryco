import type { SecretKVService } from "@ryco/client-runtime/platform";
import {
  createSavedEnvironmentCatalog,
  type SavedEnvironmentKV,
} from "@ryco/client-runtime/connection";
import {
  createSavedEnvironmentKV,
  type RegistryKV,
} from "@ryco/mobile-core/connection/savedEnvironmentKv";

import { mobileKV, mobileSecretKV } from "../platform";

export function createMobileSavedEnvironmentKV(kv: RegistryKV = mobileKV): SavedEnvironmentKV {
  return createSavedEnvironmentKV(kv);
}

export function createMobileSavedEnvironmentCatalog(input?: {
  readonly kv?: RegistryKV;
  readonly secretKV?: SecretKVService;
}): ReturnType<typeof createSavedEnvironmentCatalog> {
  return createSavedEnvironmentCatalog({
    kv: createMobileSavedEnvironmentKV(input?.kv ?? mobileKV),
    secretKV: input?.secretKV ?? mobileSecretKV,
  });
}
