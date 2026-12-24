import { createThreadSessionPrewarm } from "@ryco/mobile-core/features/composer/delivery/threadSessionPrewarm";

import { readEnvironmentApi } from "../../connection/environmentApi";

/** The phone core's session prewarm, over this app's connections. */
export const { prewarmThreadProviderSession, releaseThreadProviderSession } =
  createThreadSessionPrewarm({ readEnvironmentApi });
