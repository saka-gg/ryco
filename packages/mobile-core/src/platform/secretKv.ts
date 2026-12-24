import type { SecretKVService } from "@ryco/client-runtime/platform";

import { hubHost } from "./hubHost.ts";

/** The app's keychain, asked for on each call so importing this reads nothing. */
export const mobileSecretKV: SecretKVService = {
  get: (key) => hubHost().secretKV().get(key),
  set: (key, value) => hubHost().secretKV().set(key, value),
  remove: (key) => hubHost().secretKV().remove(key),
};
