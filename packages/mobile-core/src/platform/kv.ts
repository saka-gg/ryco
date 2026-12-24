import type { KVService } from "@ryco/client-runtime/platform";

import { hubHost } from "./hubHost.ts";

/** The app's plain storage, asked for on each call so importing this reads nothing. */
export const mobileKV: KVService = {
  getItem: (key) => hubHost().kv().getItem(key),
  setItem: (key, value) => hubHost().kv().setItem(key, value),
  removeItem: (key) => hubHost().kv().removeItem(key),
};
