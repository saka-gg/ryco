import type { ProviderSignInState } from "@ryco/contracts";
import { ProviderInstanceId } from "@ryco/contracts/provider-instance";
import { describe, expect, it } from "vite-plus/test";

import { describeProviderSignInProgress } from "./providerSignInProgress.ts";

const stateOf = (patch: Partial<ProviderSignInState>): ProviderSignInState => ({
  instanceId: ProviderInstanceId.make("codex"),
  phase: "idle",
  flowId: null,
  method: "codexDeviceCode",
  unavailableReason: null,
  interaction: null,
  expiresAt: null,
  message: null,
  ...patch,
});

const progress = (
  state: ProviderSignInState | null,
  extra: Partial<Parameters<typeof describeProviderSignInProgress>[0]> = {},
) =>
  describeProviderSignInProgress({
    view: { unavailable: null, followFailed: false },
    state,
    wasInterrupted: false,
    provider: undefined,
    displayName: "Codex",
    machine: "Studio",
    ...extra,
  });

describe("describeProviderSignInProgress", () => {
  it("waits for the machine's first answer", () => {
    expect(progress(null)).toMatchObject({
      message: "Checking sign-in on Studio…",
      isWorking: true,
    });
  });

  it("says why it is not possible before anything else", () => {
    const view = { unavailable: "Update Ryco on Studio.", followFailed: false };
    expect(progress(stateOf({ phase: "starting" }), { view }).message).toBe(view.unavailable);
  });

  it("leaves a failed connection to the error", () => {
    const view = { unavailable: null, followFailed: true };
    expect(progress(null, { view }).message).toBeNull();
  });

  it("explains the first step, also after an interruption", () => {
    const text = "Runs Codex’s sign-in on Studio. The page opens on this device.";
    expect(progress(stateOf({})).message).toBe(text);
    expect(progress(stateOf({}), { wasInterrupted: true }).message).toBe(
      `Sign-in was interrupted. Start again. ${text}`,
    );
  });

  it("leaves the word to a code, and asks for an update for what it does not know", () => {
    const interaction = {
      type: "deviceCode",
      verificationUrl: "https://example.com/device",
      userCode: "ABCD-1234",
    } as const;
    expect(progress(stateOf({ phase: "waiting", interaction })).message).toBeNull();
    expect(progress(stateOf({ phase: "waiting" })).message).toContain("needs a newer Ryco");
  });

  it("ends signed in", () => {
    expect(progress(stateOf({ phase: "succeeded" }))).toEqual({
      isSignedIn: true,
      message: "Signed in.",
      isWorking: false,
      isResult: true,
    });
  });
});
