import * as path from "node:path";

import { CONTRACTS } from "../src/contract.ts";
import { HOST_SERVICES } from "../src/host/services.ts";
import { HOST_SIGNALS } from "../src/host/signals.ts";
import { generateSwift } from "./swiftContract.ts";

export const generatedDirectory = path.resolve(
  import.meta.dirname,
  "../../../apps/ios/Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated",
);

/** The Swift this package's contracts generate right now. */
export const generateCurrentSwift = () =>
  generateSwift({ contracts: CONTRACTS, services: HOST_SERVICES, signals: HOST_SIGNALS });
