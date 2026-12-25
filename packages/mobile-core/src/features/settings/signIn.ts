import {
  describeProviderSignIn,
  formatProviderSignInCountdown,
  getProviderSignInController,
  isProviderSignInPageUrl,
  isProviderSignInTerminalWaiting,
} from "@ryco/client-runtime/state/providerSignIn";
import { EnvironmentId } from "@ryco/contracts/base-schemas";
import { ProviderInstanceId } from "@ryco/contracts/provider-instance";

import type { TopicSource, TopicValue } from "../../bridge/implement.ts";
import { every, subscribeAll } from "../../bridge/source.ts";
import { mobileHostedConnectionScopes } from "../../connection/hostedConnectionScopes.ts";
import type { settingsContract } from "./contract.ts";
import { buildProviderAccounts, lastHttpsUrl } from "./model/providerAccountsModel.ts";
import {
  describeProviderSignInProgress,
  providerSignInDeviceCode,
} from "./model/providerSignInProgress.ts";
import type { SettingsCore } from "./page.ts";

type SignInTopic = (typeof settingsContract)["topics"]["signIn"];
type Reference = SignInTopic["params"]["Type"];
type SignInValue = TopicValue<SignInTopic>;
type SignInAction = (typeof settingsContract)["commands"]["runSignIn"]["payload"]["Type"];

/**
 * Signs one provider instance in on its machine, driven by the shared controller: the machine runs
 * the provider's own login and this says what to do with it. The flow is the machine's, so closing
 * the sheet, or leaving the app for the browser, does not end it.
 */
export function createProviderSignIns({ settings }: Pick<SettingsCore, "settings">) {
  const describe = (reference: Reference) => {
    const environmentId = EnvironmentId.make(reference.environmentId);
    const instanceId = ProviderInstanceId.make(reference.instanceId);
    const { nodes: environments, configs } = settings.machines.read();
    const accounts = buildProviderAccounts({ environments, configs });
    const node = accounts.nodes.find((candidate) => candidate.environmentId === environmentId);
    const account = node?.rows?.find((row) => row.instanceId === instanceId);
    const machine =
      environments.find((candidate) => candidate.environmentId === environmentId)?.label ??
      "this machine";
    const access = node?.access ?? {
      allowed: false,
      reason: `Available when ${machine} is connected`,
    };
    const api = settings.clientOf(environmentId)?.providerSignIn ?? null;
    const controller = getProviderSignInController(environmentId, instanceId);
    const snapshot = controller.getSnapshot();
    const state = access.allowed && api !== null ? snapshot.state : null;
    return {
      environmentId,
      instanceId,
      machine,
      account,
      access,
      api,
      controller,
      snapshot,
      state,
      displayName: account?.displayName ?? reference.instanceId,
      view: describeProviderSignIn({
        snapshot,
        state,
        nodeLabel: machine,
        blockedReason: access.reason,
        connected: api !== null,
        canManage: true,
        instanceEnabled: account?.instanceEnabled ?? true,
      }),
    };
  };

  const read = (reference: Reference): SignInValue => {
    const { machine, account, controller, snapshot, state, displayName, view } =
      describe(reference);
    const { isSignedIn, message, isWorking } = describeProviderSignInProgress({
      view,
      state,
      wasInterrupted: snapshot.interrupted,
      provider: account?.provider,
      displayName,
      machine,
    });
    const interaction = providerSignInDeviceCode(state);
    const code =
      interaction === null
        ? null
        : {
            url: interaction.verificationUrl,
            code: interaction.userCode,
            opens: isProviderSignInPageUrl(interaction.verificationUrl),
          };
    const usesTerminal = code === null && isProviderSignInTerminalWaiting(state);
    const transcript = usesTerminal ? controller.transcriptText() : "";

    return {
      state: {
        title: `Sign in to ${displayName}`,
        subtitle: `On ${machine}`,
        message,
        isWorking,
        code: view.unavailable === null ? code : null,
        terminal:
          view.unavailable === null && usesTerminal
            ? {
                placeholder: "Waiting for the sign-in to print…",
                link: lastHttpsUrl(transcript),
              }
            : null,
        expiresIn:
          state?.phase === "waiting"
            ? formatProviderSignInCountdown(state.expiresAt, Date.now())
            : null,
        error: view.error,
        start:
          view.running || isSignedIn
            ? null
            : {
                label: view.startLabel,
                isEnabled: view.canStart || view.canRetryFollow,
                isBusy: view.pending === "start",
              },
        cancel: view.running
          ? {
              label: "Cancel sign-in",
              isEnabled: view.canCancel,
              isBusy: view.pending === "cancel",
            }
          : null,
        footer: view.running
          ? `The sign-in runs on ${machine}. Closing this does not stop it.`
          : null,
      },
      lists: { output: transcript.length === 0 ? [] : [{ id: "output", text: transcript }] },
    };
  };

  return {
    source: (reference: Reference): TopicSource<SignInTopic> => ({
      read: () => read(reference),
      subscribe: (changed) => {
        const { environmentId, instanceId, controller } = describe(reference);
        let attached: ReturnType<typeof describe>["api"] = null;
        let detach: (() => void) | undefined;
        /** Follows the machine's flow over the connection there is now. */
        const follow = () => {
          const { access, api } = describe(reference);
          const next = access.allowed ? api : null;
          if (next === attached) return;
          detach?.();
          attached = next;
          detach = next === null ? undefined : controller.attach(next);
        };
        follow();
        const followAndTell = (listener: () => void) => () => {
          follow();
          listener();
        };
        const stop = subscribeAll(
          [
            controller.subscribe,
            (listener) => controller.onOutput(() => listener()),
            (listener) => settings.machines.subscribe(followAndTell(listener)),
            (listener) => settings.subscribeConnections(followAndTell(listener)),
            // The countdown.
            every(1_000),
            // Keeps a Hub machine's connection while the sheet is open.
            () =>
              mobileHostedConnectionScopes.retain(environmentId, {
                type: "provider-status",
                instanceId,
              }),
          ],
          changed,
        );
        return () => {
          stop();
          detach?.();
        };
      },
    }),
    run: async ({ action, text, ...reference }: SignInAction): Promise<void> => {
      const { controller, view } = describe(reference);
      if (action === "send") controller.sendLine(text);
      else if (action === "cancel") await controller.cancel();
      else if (view.canRetryFollow) controller.retryFollowing();
      else if (view.canStart) await controller.start();
    },
  };
}
