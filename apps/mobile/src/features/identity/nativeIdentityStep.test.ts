import { describe, expect, it } from "vitest";

import {
  nativeIdentityStepKey,
  ONE_TIME_CODE_FIELD,
  reduceNativeIdentityStep,
  SIX_DIGIT_CODE_FIELD,
  type NativeIdentityStepAction,
  type NativeIdentityStepState,
} from "./nativeIdentityStep";

type Step = { readonly name: string; readonly factor?: string };

function play(
  actions: ReadonlyArray<NativeIdentityStepAction<Step>>,
): NativeIdentityStepState<Step> {
  return actions.reduce(reduceNativeIdentityStep<Step>, {
    screen: { name: "entry" },
    error: null,
  });
}

describe("native identity step errors", () => {
  it("drops a failed password's error when the user moves to the recovery-code step", () => {
    const state = play([
      { type: "show", screen: { name: "password" } },
      { type: "error", error: "Ryco could not complete that request." },
      { type: "show", screen: { name: "recovery" } },
    ]);
    expect(state).toEqual({ screen: { name: "recovery" }, error: null });
  });

  it("keeps the error while the user stays on the step", () => {
    const failed = play([
      { type: "show", screen: { name: "password" } },
      { type: "error", error: "Ryco could not complete that request." },
    ]);
    expect(failed.error).toBe("Ryco could not complete that request.");
    // Republishing the same error is not a change.
    expect(
      reduceNativeIdentityStep(failed, {
        type: "error",
        error: "Ryco could not complete that request.",
      }),
    ).toBe(failed);
  });

  it("shows an error that explains the step change, published after it", () => {
    // `verifyMailbox` returns to the entry step and says why.
    const state = play([
      { type: "show", screen: { name: "mailbox" } },
      { type: "show", screen: { name: "entry" } },
      { type: "error", error: "This Hub does not currently offer password login." },
    ]);
    expect(state).toEqual({
      screen: { name: "entry" },
      error: "This Hub does not currently offer password login.",
    });
  });

  it("clears the error on Back to the same kind of step", () => {
    const state = play([
      { type: "show", screen: { name: "password" } },
      { type: "error", error: "Ryco could not complete that request." },
      { type: "show", screen: { name: "entry" } },
    ]);
    expect(state.error).toBeNull();
  });
});

describe("native identity step key", () => {
  it("gives the username, password and code steps distinct field identities", () => {
    const keys = [
      nativeIdentityStepKey({ name: "entry" }),
      nativeIdentityStepKey({ name: "password" }),
      nativeIdentityStepKey({ name: "factor", factor: "email_code" }),
      nativeIdentityStepKey({ name: "factor", factor: "totp" }),
      nativeIdentityStepKey({ name: "recovery" }),
      nativeIdentityStepKey({ name: "mailbox" }),
      nativeIdentityStepKey({ name: "reset-request" }),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("is stable for the same step", () => {
    expect(nativeIdentityStepKey({ name: "factor", factor: "email_code" })).toBe(
      nativeIdentityStepKey({ name: "factor", factor: "email_code" }),
    );
  });
});

describe("six-digit code fields", () => {
  it("ask for the number pad, six digits at most", () => {
    expect(SIX_DIGIT_CODE_FIELD).toEqual({ keyboardType: "number-pad", maxLength: 6 });
  });

  it("offer one-time-code autofill for sign-in codes", () => {
    expect(ONE_TIME_CODE_FIELD).toEqual({
      keyboardType: "number-pad",
      maxLength: 6,
      textContentType: "oneTimeCode",
      autoComplete: "one-time-code",
    });
  });
});
