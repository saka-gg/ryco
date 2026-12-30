import * as path from "node:path";

import { CONTRACTS } from "../src/contract.ts";
import { HOST_SERVICES } from "../src/host/services.ts";
import { HOST_SIGNALS } from "../src/host/signals.ts";
import { routePresentationsSource } from "./routePresentations.ts";
import { generateSwift } from "./swiftContract.ts";
import { startupTextsSource } from "./startupTexts.ts";

export const generatedDirectory = path.resolve(
  import.meta.dirname,
  "../../../apps/ios/Packages/RycoRuntime/Sources/RycoRuntime/Contract/Generated",
);

/** The Swift this package's contracts and route table generate right now. */
export function generateCurrentSwift() {
  const generated = generateSwift({
    contracts: CONTRACTS,
    services: HOST_SERVICES,
    signals: HOST_SIGNALS,
  });
  return {
    ...generated,
    files: [...generated.files, routePresentationsSource(), startupTextsSource()],
  };
}
