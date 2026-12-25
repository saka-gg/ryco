import { implementFeature, type Feature } from "../../bridge/implement.ts";
import { readConnectionLog } from "../../diagnostics/watchConnections.ts";
import { diagnosticsContract } from "./contract.ts";

export function diagnosticsFeature(): Feature {
  return implementFeature(diagnosticsContract, {
    topics: {},
    commands: { readConnectionLog: () => ({ text: readConnectionLog() }) },
  });
}
