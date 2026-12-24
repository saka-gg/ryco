import type { EnvironmentId } from "@ryco/contracts";
import { expect, it, vi } from "vite-plus/test";

const machine = vi.hoisted(() => ({ allowed: true, api: {} }));
vi.mock("../../connection/environmentApi", () => ({ ensureEnvironmentApi: () => machine.api }));
vi.mock("../../connection/nodeMethodCapability", () => ({
  mobileNodeMethodCapability: () =>
    machine.allowed
      ? { hub: true, allowed: true, reason: null, kind: "ready" }
      : { hub: true, allowed: false, reason: "This machine is catching up.", kind: "stale" },
}));

import { changeThreadGoal } from "./threadGoalChange";

const STUDIO = "studio" as EnvironmentId;

it("sends nothing to a connected Hub machine whose session does not take commands", async () => {
  const send = vi.fn(async () => {});
  machine.allowed = false;
  await expect(changeThreadGoal(STUDIO, true, send)).rejects.toThrow(
    "This machine is catching up.",
  );
  expect(send).not.toHaveBeenCalled();
  machine.allowed = true;
  await changeThreadGoal(STUDIO, true, send);
  expect(send).toHaveBeenCalledExactlyOnceWith(machine.api);
});
