import type { EnvironmentId } from "@ryco/contracts";
import { expect, it } from "vite-plus/test";

import type { InboxEnvironment } from "./model/inboxModel.ts";
import { reconnectingMachines } from "./sources.ts";

const machine = (id: string, fields: Partial<InboxEnvironment>): InboxEnvironment => ({
  environmentId: id as EnvironmentId,
  label: id,
  connectionState: "reconnecting",
  mutationReady: false,
  shellCurrent: false,
  ...fields,
});

it("tells the machines that come back from those that connect for the first time", () => {
  const machines = [
    machine("new", {}),
    machine("was-live", { shellCurrent: true }),
    machine("saved", { stale: true }),
    machine("away", { stale: true, connectionState: "offline" }),
    machine("over-the-hub", { stale: true, connectionState: "offline" }),
  ];
  const hub = { reconnecting: new Set(["over-the-hub" as EnvironmentId]) };
  expect([...reconnectingMachines(machines, hub)]).toEqual(["was-live", "saved", "over-the-hub"]);
});
