import { i18n } from "@ryco/client-runtime/i18n";
import { hostedHubStore } from "@ryco/client-runtime/authorization";

import { hubText } from "./texts.ts";
import { subscribeAll } from "../../bridge/source.ts";
import {
  isMobileHostedModeAvailable,
  subscribeMobileHostedModeAvailability,
} from "../../hostedHub/runtimeAvailability.ts";
import { subscribeHubLaunchState } from "../../hostedHub/retainedSessionAccess.ts";
import { isDirectoryPending, type HubMachineReference } from "./hubMachines.ts";
import { confirmation } from "./hubSession.ts";
import { channelSessions, subscribeChannelSessions, trustModel } from "./lazy.ts";
import { CLAIM_SYMBOLS } from "./model/e2eeTrustSymbols.ts";
import type { E2eeTrustAction } from "./model/e2eeTrustUiModel.ts";
import { resolveExactNodeRoute } from "./model/exactNodeRouteModel.ts";

const NOTHING = {
  loading: true,
  unavailable: null as string | null,
  machineLabel: "",
  channel: { encrypted: false, symbol: "lock", label: "", message: "" },
  situation: null,
  unverifiedHub: null,
  actions: [],
  diagnosticsCaption: "",
};

const DECISIONS = {
  "record-legacy-consent": "connect-unencrypted",
  "re-pair": "forget-identity",
} as const;
export type SecurityDecision = (typeof DECISIONS)[keyof typeof DECISIONS];

function readView(reference: HubMachineReference) {
  const target = resolveExactNodeRoute(reference, hostedHubStore.getState().nodes);
  const model = trustModel.read();
  const sessions = channelSessions.read();
  if (target === null || model === null || sessions === null) return null;
  return {
    target,
    view: model.deriveE2eeSecurityView({
      t: hubText(),
      session: sessions.getMobileE2eeSessionState(target.environmentId),
      hostedModeAvailable: isMobileHostedModeAvailable(),
      // The trust store reports a document it cannot read only by refusing each change to it.
      trustStateUnreadable: false,
      onOpenVerification: () => undefined,
      now: () => Date.now(),
    }),
  };
}

function decisionOf(action: E2eeTrustAction): SecurityDecision | null {
  return action.id === "record-legacy-consent" || action.id === "re-pair"
    ? DECISIONS[action.id]
    : null;
}

/** The screen's sections, in the order they are shown. */
export function machineSecuritySource(reference: HubMachineReference) {
  return {
    read: () => {
      const t = hubText();
      const titles = {
        machineTitle: t("security.machine"),
        diagnosticsTitle: t("security.thisDevice"),
      };
      const current = readView(reference);
      if (current === null) {
        const known = resolveExactNodeRoute(reference, hostedHubStore.getState().nodes) !== null;
        const loading = known || isDirectoryPending();
        return {
          state: {
            ...NOTHING,
            ...titles,
            loading,
            unavailable: loading ? null : t("verify.missing"),
          },
          lists: { diagnostics: [] },
        };
      }
      const { view, target } = current;
      // Both lead to the ceremony; where an identity was unexpected, its own words do.
      const pairing = view.resolutions.find((action) => action.id === "start-pairing");
      const verifying = pairing ?? view.pair;
      const situation =
        view.situationTitle === null || view.situationMessage === null
          ? null
          : { title: view.situationTitle, message: view.situationMessage };
      const verify = verifying && {
        id: "verify" as const,
        label: verifying.label,
        destructive: false,
        primary: situation !== null,
        confirm: null,
      };
      const decisions = [...view.resolutions, view.rePair].flatMap((action) => {
        const id = action === null ? null : decisionOf(action);
        return action === null || id === null
          ? []
          : [
              {
                id,
                label: action.label,
                destructive: action.destructive,
                primary: false,
                confirm: action.confirm === undefined ? null : confirmation(action.confirm),
              },
            ];
      });
      return {
        state: {
          ...titles,
          loading: false,
          unavailable: view.available ? null : view.unavailableMessage,
          machineLabel: target.node.label,
          channel: {
            encrypted: view.claim === "verified" || view.claim === "account-trusted",
            symbol: CLAIM_SYMBOLS[view.claim],
            label: view.channelLabel,
            message: view.channelMessage,
          },
          situation,
          unverifiedHub: view.unverifiedHub
            ? {
                title: view.unverifiedHubTitle,
                message: view.unverifiedHubMessage,
                action: verify,
              }
            : null,
          actions: [
            // The warning has its own button for it.
            ...(verify === null || view.unverifiedHub ? [] : [verify]),
            ...decisions,
          ],
          diagnosticsCaption: view.diagnosticsCaption,
        },
        lists: {
          diagnostics: view.diagnostics.map(({ id, label, count }) => ({
            id,
            label,
            count,
            attempts: t("security.attempts", { count }),
          })),
        },
      };
    },
    subscribe: (listener: () => void) =>
      subscribeAll(
        [
          i18n.subscribe,
          trustModel.subscribe,
          subscribeChannelSessions,
          (changed) => hostedHubStore.subscribe(changed),
          subscribeHubLaunchState,
          subscribeMobileHostedModeAvailability,
        ],
        listener,
      ),
  };
}

/** Runs what the person confirmed, if the screen still offers it. */
export async function runSecurityDecision(
  reference: HubMachineReference,
  decision: SecurityDecision,
): Promise<"done" | "not-offered" | "failed"> {
  await Promise.all([trustModel.ready(), channelSessions.ready()]);
  const view = readView(reference)?.view;
  const offered = view?.available
    ? [...view.resolutions, view.rePair].find(
        (action) => action !== null && decisionOf(action) === decision,
      )
    : undefined;
  if (!offered) return "not-offered";
  return (await offered.run()) === false ? "failed" : "done";
}
