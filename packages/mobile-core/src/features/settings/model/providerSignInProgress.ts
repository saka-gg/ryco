import {
  isProviderSignInTerminalWaiting,
  providerSignInOutcome,
  type ProviderSignInView,
} from "@ryco/client-runtime/state/providerSignIn";
import type { ProviderSignInState, ServerProvider } from "@ryco/contracts";
import { isUnknownUnionMember } from "@ryco/contracts/base-schemas";
import { providerSignInSettled } from "@ryco/shared/providerSignIn";

export interface ProviderSignInProgress {
  readonly isSignedIn: boolean;
  /** The next step, or how it ended; null while a code, a terminal or an error says it. */
  readonly message: string | null;
  /** Something to wait for. */
  readonly isWorking: boolean;
  /** The message is how it ended, not a hint. */
  readonly isResult: boolean;
}

/** The code to enter on the provider's page, while the machine waits for that. */
export function providerSignInDeviceCode(state: ProviderSignInState | null) {
  const interaction = state?.phase === "waiting" ? state.interaction : null;
  return interaction !== null &&
    !isUnknownUnionMember(interaction) &&
    interaction.type === "deviceCode"
    ? interaction
    : null;
}

function idleText(state: ProviderSignInState, displayName: string, machine: string): string {
  const runs = `Runs ${displayName}’s sign-in on ${machine}.`;
  return state.method === "terminal"
    ? `${runs} Answer its prompts here.`
    : `${runs} The page opens on this device.`;
}

/** Where a provider's sign-in is, in words. */
export function describeProviderSignInProgress(input: {
  readonly view: Pick<ProviderSignInView, "unavailable" | "followFailed">;
  /** The machine's flow; null until it answered, or while this device may not follow it. */
  readonly state: ProviderSignInState | null;
  readonly wasInterrupted: boolean;
  /** As its machine last reported it; undefined once it no longer does. */
  readonly provider: ServerProvider | undefined;
  readonly displayName: string;
  readonly machine: string;
}): ProviderSignInProgress {
  const { view, state, provider, displayName, machine } = input;
  // The machine shows a finished sign-in for a while, then idles; the account stays. Settled, not
  // only reported: Grok never names its account, so a ready one is signed in.
  const isSignedIn =
    state !== null &&
    (state.phase === "succeeded" ||
      (state.phase === "idle" && provider !== undefined && providerSignInSettled(provider)));
  const say = (
    message: string | null,
    kind: { readonly isWorking?: boolean; readonly isResult?: boolean } = {},
  ): ProviderSignInProgress => ({
    isSignedIn,
    message,
    isWorking: kind.isWorking ?? false,
    isResult: kind.isResult ?? false,
  });

  if (view.unavailable !== null) return say(view.unavailable);
  if (view.followFailed) return say(null);
  if (state === null) return say(`Checking sign-in on ${machine}…`, { isWorking: true });
  if (isSignedIn) {
    // Named by its label, never its email: no other screen of the app shows a provider's email.
    const label = provider?.auth.label;
    return say(label ? `Signed in as ${label}.` : "Signed in.", { isResult: true });
  }
  switch (state.phase) {
    case "idle":
      return say(
        state.method === null
          ? (state.unavailableReason ?? "Sign-in from Ryco is not available for this instance.")
          : `${input.wasInterrupted ? "Sign-in was interrupted. Start again. " : ""}${idleText(state, displayName, machine)}`,
      );
    case "starting":
      return say(`Starting the sign-in on ${machine}…`, { isWorking: true });
    case "waiting":
      return say(
        providerSignInDeviceCode(state) !== null || isProviderSignInTerminalWaiting(state)
          ? null
          : "This sign-in needs a newer Ryco on this device. Update the app to continue, or cancel the sign-in.",
      );
    case "verifying":
      return say("Checking the account…", { isWorking: true });
    default:
      return say(providerSignInOutcome(state), { isResult: true });
  }
}
