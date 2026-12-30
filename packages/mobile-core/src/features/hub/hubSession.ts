import {
  hostedAccountStore,
  hostedHubController,
  hostedHubStore,
  type HostedHubState,
} from "@ryco/client-runtime/authorization";
import { i18n } from "@ryco/client-runtime/i18n";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";

import { hubText, type HubText } from "./texts.ts";
import { subscribeAll } from "../../bridge/source.ts";
import {
  getMobileNativeDeviceSecurityStatus,
  subscribeMobileNativeE2eeEnrollment,
} from "../../hostedHub/e2eeEnrollment.ts";
import {
  resolveLaunchAccountStatus,
  subscribeHubLaunchState,
} from "../../hostedHub/retainedSessionAccess.ts";
import {
  getMobileHostedUnavailableReason,
  isMobileHostedModeAvailable,
  subscribeMobileHostedModeAvailability,
} from "../../hostedHub/runtimeAvailability.ts";
import { isMobileHostedModeConfigured } from "../../hostedHub/runtimeConfig.ts";
import { localizeStatus } from "./status.ts";
import { channelSessions, subscribeChannelSessions } from "./lazy.ts";
import {
  deriveHostedAccountView,
  deriveHostedSignInView,
  hostedStatusTone,
  type HostedAuthConfirmation,
  type HostedSignInSurface,
} from "./model/hostedAuthModel.ts";

const nothing = () => undefined;

/** The shared state with the account status a screen may show before the launch check answered. */
export function readHubState(): HostedHubState {
  const state = hostedHubStore.getState();
  const accountStatus = resolveLaunchAccountStatus(state.accountStatus);
  return accountStatus === state.accountStatus ? state : { ...state, accountStatus };
}

/** Whether `readHubState` says "authenticating" only because the saved sign-in is being checked. */
export const isCheckingSavedSignIn = (state: HostedHubState): boolean =>
  state.accountStatus === "authenticating" &&
  hostedHubStore.getState().accountStatus !== "authenticating";

/** What was locked on the channel to a machine; the machine in use by default. */
export const channelStatus = (environmentId: string | null) =>
  channelSessions.read()?.getMobileE2eeSessionState(environmentId).channel ?? "unavailable";

export const confirmation = (confirm: Omit<HostedAuthConfirmation, "destructive">) => ({
  title: confirm.title,
  message: confirm.message,
  confirmLabel: confirm.confirmText,
});

const PHASES = {
  unavailable: "unavailable",
  "hub-unreachable": "unreachable",
  "signed-out": "signed-out",
  "first-run": "first-run",
  authenticating: "signing-in",
  "session-expired": "session-expired",
  "signing-out": "signing-out",
  // Only the browser and the Expo app register accounts, which is when codes are shown.
  "recovery-codes": "signed-in",
  authenticated: "signed-in",
} as const satisfies Record<HostedSignInSurface, string>;

const METHODS = { "sign-in": "browser", "sign-in-github": "github" } as const;
const methodOf = (id: string) => (id === "sign-in" || id === "sign-in-github" ? METHODS[id] : null);

const sessionWords = (t: HubText) => ({
  retry: t("action.tryAgain"),
  cancel: t("action.cancel"),
  done: t("action.done"),
  signOut: t("session.signOut"),
  or: t("session.or"),
  addMachine: t("session.addMachine"),
  notReached: t("session.notReached"),
  notCancelled: t("session.notCancelled"),
  notSignedOut: t("session.notSignedOut"),
  notConfirmed: t("session.notConfirmed"),
});

const words = (hub: HubText) => {
  const t = i18n.translator(i18n.getSnapshot(), mobileSettingsMessages);
  return { ...sessionWords(hub), hub: t("hub.title"), hubDomain: t("hub.domain") };
};

/** The buttons and labels of `hub.account` that are the same for every section. */
export const accountWords = (t: HubText) => ({
  status: t("account.status"),
  codesTitle: t("account.codesTitle"),
  codesNote: t("account.codesNote"),
  copyCodes: t("account.copyCodes"),
  showDetails: t("account.showDetails"),
  hideDetails: t("account.hideDetails"),
  options: t("account.options"),
  save: t("action.save"),
  cancel: t("action.cancel"),
});

type Phase = "starting" | (typeof PHASES)[HostedSignInSurface];

/**
 * The first use of the Hub: settles the launch's session check, then loads the
 * key every request is signed with. False on a phone that cannot sign in.
 */
export const prepareHubSession = async (): Promise<boolean> =>
  (await import("../../hostedHub/runtime.ts")).ensureMobileHostedDeviceKey();

export function createHubSession() {
  /** Whether this phone was found able, or unable, to sign in. */
  let prepared = false;
  const listeners = new Set<() => void>();

  const prepare = async (): Promise<boolean> => {
    try {
      return await prepareHubSession();
    } finally {
      // Also after an error: the screen then offers a retry, not a spinner.
      prepared = true;
      for (const listener of [...listeners]) listener();
    }
  };

  /** Which providers the Hub offers, asked for once each time nobody is signed in. */
  const loadMethods = () => {
    if (!prepared || !isMobileHostedModeAvailable()) return;
    const { accountStatus } = hostedHubStore.getState();
    if (accountStatus !== "signed-out" && accountStatus !== "session-expired") return;
    if (hostedAccountStore.getState().externalIdentityConfigurationStatus !== "idle") return;
    void hostedHubController.refreshExternalIdentityConfiguration();
  };

  const read = () => {
    const t = hubText();
    const state = readHubState();
    const available = isMobileHostedModeAvailable();
    const view = deriveHostedSignInView({
      state,
      t,
      externalIdentityConfiguration: hostedAccountStore.getState().externalIdentityConfiguration,
      hostedModeAvailable: available,
      e2eeStatus: channelStatus(state.selectedNode?.environmentId ?? null),
      nativeDeviceSecurityStatus: getMobileNativeDeviceSecurityStatus(),
      onPairDevice: nothing,
      onDone: nothing,
    });
    const surface = PHASES[view.surface];
    const starting =
      isCheckingSavedSignIn(state) ||
      (!prepared && (surface === "unavailable" || surface === "signed-out"));
    const phase: Phase = starting ? "starting" : surface;
    const account = deriveHostedAccountView({
      state,
      t,
      hostedModeAvailable: available,
      e2eeStatus: channelStatus(state.selectedNode?.environmentId ?? null),
      nativeDeviceSecurityStatus: getMobileNativeDeviceSecurityStatus(),
      onSignIn: nothing,
      actionStatus: hostedAccountStore.getState().actionStatus,
    });
    const signOut = account.rows.find((row) => row.id === "sign-out")?.confirm;
    const title = starting ? t("session.starting") : view.title;
    const detail = starting ? t("session.checking") : view.detail;
    // The account's page only knows signed in or not; why the Hub cannot be used is said by the other.
    const namesAccount =
      !starting &&
      (account.signedIn ||
        phase === "signed-out" ||
        phase === "first-run" ||
        phase === "session-expired");
    const signInMethods = starting
      ? []
      : [view.primaryAction, ...view.providerActions].flatMap((action) => {
          const id = action === null ? null : methodOf(action.id);
          return action === null || id === null ? [] : [{ id, label: action.label }];
        });
    return {
      phase,
      unavailableReason:
        phase !== "unavailable"
          ? null
          : isMobileHostedModeConfigured()
            ? (getMobileHostedUnavailableReason() ?? ("device-security" as const))
            : ("not-configured" as const),
      title,
      detail,
      accountTitle: namesAccount ? account.title : title,
      accountDetail: namesAccount ? account.detail : detail,
      account: account.signedIn
        ? { displayName: account.displayName ?? "", role: account.roleLabel }
        : null,
      status:
        account.statusIndicator === null || account.statusText === null
          ? null
          : {
              ...hostedStatusTone(account.statusIndicator),
              ...localizeStatus(account.statusText, t),
            },
      failure:
        view.errorMessage === null || starting
          ? null
          : { message: view.errorMessage, reason: state.errorReason ?? null },
      signInMethods,
      // Also while the browser is open: the way back to the screen that can cancel it.
      signInLabel: signInMethods.length > 0 || phase === "signing-in" ? t("session.browser") : null,
      canCancel: phase === "signing-in",
      canRetry:
        phase === "unreachable" || (phase === "unavailable" && isMobileHostedModeConfigured()),
      canSignOut: signOut !== undefined && phase !== "signing-out",
      signOut: signOut === undefined ? null : confirmation(signOut),
      deliveryUnknown:
        account.deliveryUnknown === null || state.selectedNode === null
          ? null
          : {
              environmentId: state.selectedNode.environmentId,
              message: account.deliveryUnknown.message,
              label: account.deliveryUnknown.action.label,
              enabled: !account.deliveryUnknown.action.disabled,
            },
      words: words(t),
    };
  };

  return {
    prepare,
    read,
    subscribe: (listener: () => void): (() => void) => {
      const changed = () => {
        loadMethods();
        listener();
      };
      const stop = subscribeAll(
        [
          (next) => {
            listeners.add(next);
            return () => listeners.delete(next);
          },
          (next) => hostedHubStore.subscribe(next),
          (next) => hostedAccountStore.subscribe(next),
          subscribeHubLaunchState,
          subscribeMobileHostedModeAvailability,
          subscribeMobileNativeE2eeEnrollment,
          subscribeChannelSessions,
          i18n.subscribe,
        ],
        changed,
      );
      void prepare().catch((error: unknown) =>
        console.error("The Hub sign-in could not be prepared.", error),
      );
      return stop;
    },
    retry: async (): Promise<void> => {
      const asked = hostedHubStore.getState().accountStatus === "unavailable";
      await prepare();
      if (asked && hostedHubStore.getState().accountStatus === "unavailable") {
        await hostedHubController.bootstrap();
      }
    },
  };
}
