import {
  getHostedHubApi,
  hostedHubController,
  hostedHubStore,
  type HostedHubNode,
} from "@ryco/client-runtime/authorization";
import { i18n } from "@ryco/client-runtime/i18n";
import { nodeRevokeMessages } from "@ryco/client-runtime/i18n/messages/nodeRevoke";
import {
  HOSTED_NODE_REVOKE_REASON_CODE,
  hostedNodeRevokeConfirmation,
  hostedNodeRevokeFailure,
  hostedNodeRevokedNotice,
  hostedNodeRevokeRetryable,
} from "@ryco/client-runtime/machineAccess/hostedNodeRevoke";

import { hubText } from "./texts.ts";
import {
  deriveHubRevokeAvailability,
  hubNodePlatformLabel,
} from "../connection/model/machineAccessModel.ts";
import { connectionText } from "../connection/texts.ts";
import { attemptHostedNodeRevoke } from "../connection/model/machineAccessOperations.ts";
import type { HubMachineReference } from "./hubMachines.ts";
import { resolveExactNodeRoute } from "./model/exactNodeRouteModel.ts";

const translator = () => i18n.translator(i18n.getSnapshot(), nodeRevokeMessages);

const availability = (node: HostedHubNode) => {
  const { accountStatus, account } = hostedHubStore.getState();
  return deriveHubRevokeAvailability(
    {
      node,
      signedIn: accountStatus === "authenticated",
      accountRole: account?.role ?? null,
    },
    connectionText(),
  );
};

/** Whether this person can take the machine off the Hub, and what they are asked first. */
export function readRevocation(node: HostedHubNode) {
  const allowed = availability(node);
  const t = translator();
  const hub = hubText();
  const { title, subjectId, subjectPrompt, consequences, ...labels } = hostedNodeRevokeConfirmation(
    node,
    t,
  );
  return {
    revokeLabel: allowed.kind === "available" ? hub("machine.revokeAction") : hub("machine.revoke"),
    detail: allowed.kind === "available" ? hub("machine.revokeDetail") : allowed.detail,
    question:
      allowed.kind !== "available"
        ? null
        : {
            title,
            subjectPrompt,
            facts: [
              { label: t("subject.node"), value: node.label, isIdentifier: false },
              { label: t("subject.id"), value: subjectId, isIdentifier: true },
              {
                label: t("subject.platform"),
                value: hubNodePlatformLabel(node, connectionText()),
                isIdentifier: false,
              },
            ],
            consequences: consequences.map(({ text }) => text),
            confirmLabel: labels.confirmLabel,
            pendingLabel: labels.pendingLabel,
            cancelLabel: labels.cancelLabel,
            dismissLabel: labels.dismissLabel,
            doneLabel: hub("action.done"),
            unanswered: hostedNodeRevokeFailure({ status: 0 }, "app", t).message,
          },
  };
}

export type RevokeOutcome =
  | { readonly notice: string }
  | { readonly code: "not-allowed" | "failed" | "settled"; readonly message: string };

/** Takes the machine off the Hub. Answers once the Hub has, not when the list has changed. */
export async function revokeMachine(reference: HubMachineReference): Promise<RevokeOutcome> {
  const target = resolveExactNodeRoute(reference, hostedHubStore.getState().nodes);
  if (target === null) {
    return { code: "not-allowed", message: hubText()("machine.notListed") };
  }
  const { node } = target;
  const allowed = availability(node);
  if (allowed.kind !== "available") return { code: "not-allowed", message: allowed.detail };
  const failure = await attemptHostedNodeRevoke(
    () => getHostedHubApi().revokeNode(node.id, HOSTED_NODE_REVOKE_REASON_CODE),
    translator(),
  );
  if (failure !== null) {
    return {
      code: hostedNodeRevokeRetryable(failure) ? "failed" : "settled",
      message: failure.message,
    };
  }
  // A list that cannot be read again must not hide that the machine is revoked.
  void hostedHubController.refreshDirectory().catch(() => undefined);
  return { notice: hostedNodeRevokedNotice(node.label, translator()) };
}
