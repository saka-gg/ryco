/**
 * Runs the app's UI tests against a real node on this Mac.
 *
 *   node apps/ios/scripts/e2e.ts [--simulator <udid>] [--only <Target/Class/test>]
 *
 * `--only` can be repeated and takes lists: `--only A,B --only C`.
 *
 * Starts a scratch node, puts chats on it, runs `xcodebuild test` and stops the
 * node again. Without `--simulator` it takes a free one of the shared simulators
 * (`simulator.ts`). Several checkouts can run it at once. Results, with the tests'
 * screenshots, are written next to the derived data; the path is printed.
 */
import { parseArgs } from "node:util";

import { automationRequests } from "./scratchAutomations.ts";
import { providerRequests } from "./scratchProviders.ts";
import { startScratchNode } from "./scratchNode.ts";
import { temporaryRequests } from "./scratchTemporary.ts";
import { runUITests } from "./uiTests.ts";

const { values } = parseArgs({
  options: {
    simulator: { type: "string" },
    only: { type: "string", multiple: true },
  },
});
await runUITests({
  ...values,
  startNode: startScratchNode,
  prepare: async (node, simulator) => ({
    environment: {},
    requests: {
      ...automationRequests(node),
      ...temporaryRequests(node, simulator),
      ...providerRequests(node),
    },
  }),
});
