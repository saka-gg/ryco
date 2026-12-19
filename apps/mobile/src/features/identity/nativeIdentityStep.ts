import type { TextInputProps } from "react-native";

/**
 * The sign-in screen's current step and the error that belongs to it.
 *
 * An error is the answer to something the user did on one step. Moving to
 * another step clears it, so a failed password never reappears under "Use a
 * recovery code"; failing again on the new step shows that step's own error.
 * Staying on a step keeps its error until the next attempt there.
 */
export interface NativeIdentityStepState<Step> {
  readonly screen: Step;
  readonly error: string | null;
}

export type NativeIdentityStepAction<Step> =
  | { readonly type: "show"; readonly screen: Step }
  | { readonly type: "error"; readonly error: string | null };

export function reduceNativeIdentityStep<Step>(
  state: NativeIdentityStepState<Step>,
  action: NativeIdentityStepAction<Step>,
): NativeIdentityStepState<Step> {
  switch (action.type) {
    case "show":
      return { screen: action.screen, error: null };
    case "error":
      return state.error === action.error ? state : { screen: state.screen, error: action.error };
  }
}

/**
 * React's identity for one step's fields.
 *
 * Every step renders its fields in the same slot, so without a key React keeps
 * the previous step's focused native text field and only patches its props. A
 * focused field does not swap its keyboard for a patched `keyboardType`: the
 * email-code field after the password kept the text keyboard, and the username
 * field after Back kept the password's. A new key per step mounts each step's
 * fields fresh, and the step's field takes focus with its own keyboard.
 *
 * Not fixed by this: iOS keeps the "secure text field" accessibility role on a
 * native text field that was once secure, and Fabric recycles text-field views,
 * so a later field can still be announced as secure. That needs a native fix.
 */
export function nativeIdentityStepKey(step: {
  readonly name: string;
  readonly factor?: string;
}): string {
  return step.factor === undefined ? step.name : `${step.name}:${step.factor}`;
}

/** A six-digit code: the number pad, and nothing longer. */
export const SIX_DIGIT_CODE_FIELD = {
  keyboardType: "number-pad",
  maxLength: 6,
} as const satisfies TextInputProps;

/**
 * A six-digit sign-in code (mailed, or from an authenticator): also the
 * one-time-code content type, so iOS offers the code from Mail, Messages or
 * Passwords (Android: the SMS one-time-code autofill hint). Not for the
 * authenticator field of a password reset, where iOS would offer the reset
 * email's code the user just entered.
 */
export const ONE_TIME_CODE_FIELD = {
  ...SIX_DIGIT_CODE_FIELD,
  textContentType: "oneTimeCode",
  autoComplete: "one-time-code",
} as const satisfies TextInputProps;
