import { EnvironmentId } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import { deriveWorkspaceRecovery } from "./workspaceRecovery.ts";

type Input = Parameters<typeof deriveWorkspaceRecovery>[0];

const [studio, laptop] = [EnvironmentId.make("env_studio"), EnvironmentId.make("env_laptop")];
const machine = (environmentId: EnvironmentId, ready = false, eligible = true) => ({
  environmentId,
  eligible,
  ready,
  failed: false,
  refused: false,
});

function recovery(input: Partial<Omit<Input, "hub">> & { readonly hub?: Partial<Input["hub"]> }) {
  const { reconnecting, ...rest } = deriveWorkspaceRecovery({
    hostedAvailable: true,
    launching: false,
    savedOnline: [],
    candidates: [machine(studio), machine(laptop)],
    isDemanded: () => true,
    isFailing: () => false,
    ...input,
    hub: {
      accountStatus: "authenticated",
      browserStatus: "current",
      directoryStatus: "ready",
      accessRecoveryPending: false,
      ...input.hub,
    },
  });
  return { ...rest, reconnecting: [...reconnecting] };
}

describe("how the Hub's machines come back", () => {
  it("names every machine that is online while access is checked", () => {
    const candidates = [machine(studio), machine(laptop, false, false)];
    const checking = {
      hub: { browserStatus: "checking-access" },
      isDemanded: () => false,
    } as const;
    expect(recovery({ candidates, ...checking }).reconnecting).toEqual([studio]);
    const refused = { ...machine(laptop), failed: true, refused: true };
    expect(recovery({ candidates: [machine(studio), refused], ...checking }).reconnecting).toEqual([
      studio,
    ]);
  });

  it("names the ones that are asked for once it was", () => {
    const candidates = [machine(studio, true), machine(laptop)];
    expect(recovery({ candidates }).reconnecting).toEqual([laptop]);
    expect(recovery({ candidates, isDemanded: () => false }).reconnecting).toEqual([]);
  });

  it("goes on while attempts fail, and stops when a machine refuses", () => {
    expect(recovery({ isFailing: () => true })).toMatchObject({ failing: true, stopped: null });
    const stopped = {
      reconnecting: [],
      failing: true,
      stopped: "Could not connect to your machines.",
    };
    expect(recovery({ isFailing: () => true, isDemanded: () => false })).toEqual(stopped);
    // Also while a screen still asks for it.
    const candidates = [{ ...machine(studio), failed: true, refused: true }];
    expect(recovery({ candidates, isFailing: () => true })).toEqual(stopped);
  });

  it("says when the Hub cannot be reached and nothing tries again", () => {
    const hub = { browserStatus: "stale" } as const;
    expect(recovery({ hub })).toMatchObject({ stopped: "Could not reach your Hub." });
    expect(recovery({ hub: { ...hub, accessRecoveryPending: true } })).toEqual({
      reconnecting: [studio, laptop],
      failing: true,
      stopped: null,
    });
  });

  it("goes by the saved list until a launch has the Hub's answer", () => {
    const savedOnline = [studio];
    expect(recovery({ launching: true, savedOnline, candidates: [] }).reconnecting).toEqual(
      savedOnline,
    );
    expect(
      recovery({ hub: { directoryStatus: "loading" }, savedOnline, candidates: [] }).reconnecting,
    ).toEqual(savedOnline);
  });

  it("says nothing without a network or an account", () => {
    const nothing = { reconnecting: [], failing: false, stopped: null };
    expect(recovery({ hub: { browserStatus: "offline" } })).toEqual(nothing);
    expect(recovery({ hub: { accountStatus: "signed-out" } })).toEqual(nothing);
    expect(recovery({ hub: { accountStatus: "unavailable" }, hostedAvailable: false })).toEqual(
      nothing,
    );
  });
});
