import { i18n } from "@ryco/client-runtime/i18n";
import { hostedHubStore } from "@ryco/client-runtime/authorization";

import { hubText } from "./texts.ts";
import { subscribeAll } from "../../bridge/source.ts";
import { readMobileHostedConnectionCoordinator } from "../../connection/hostedConnectionCoordinator.ts";
import { subscribeHubLaunchState } from "../../hostedHub/retainedSessionAccess.ts";
import { subscribeMobileHostedModeAvailability } from "../../hostedHub/runtimeAvailability.ts";
import { isDirectoryPending, type HubMachineReference } from "./hubMachines.ts";
import { channelSessions, subscribeChannelSessions, trustModel } from "./lazy.ts";
import type { E2eeVerificationDraft } from "./model/e2eeTrustUiModel.ts";
import { resolveExactNodeRoute } from "./model/exactNodeRouteModel.ts";
type Path = "approval" | "recovery";

export class CeremonyError extends Error {
  readonly code: "not-offered" | "number-changed" | "failed" | "not-connected";

  constructor(code: CeremonyError["code"], message: string) {
    super(message);
    this.name = "CeremonyError";
    this.code = code;
  }
}

const EMPTY_DRAFT: E2eeVerificationDraft = {
  enteredFingerprint: "",
  comparisonAcknowledged: false,
  busy: false,
  errorMessage: null,
};

/**
 * One machine's verification while its screen is open. What it may do, and
 * every word of it, is the trust model's; this keeps what the person entered,
 * keeps the machine connected for the ceremony, and connects it anew after.
 */
function createCeremony(reference: HubMachineReference) {
  const listeners = new Set<() => void>();
  let path: Path = "approval";
  let draft = EMPTY_DRAFT;
  /** The number the person compared. Another account's, on the same machine, is a different one. */
  let comparedNumber: string | null = null;
  /** The number moved on after the person compared it: said until the next answer. */
  let numberChanged = false;
  let busy = false;
  let error: string | null = null;
  /** The request is saved but no connection carried it yet: it is offered again. */
  let requestNotSent = false;
  let release: (() => void) | null = null;
  let stop: (() => void) | null = null;

  const changed = () => {
    for (const listener of [...listeners]) listener();
  };

  const findTarget = () => resolveExactNodeRoute(reference, hostedHubStore.getState().nodes);

  /** Holds the machine's connection as soon as the Hub lists it, and only while it does. */
  const hold = () => {
    if (findTarget() === null) {
      release?.();
      release = null;
      return;
    }
    if (release !== null) return;
    const coordinator = readMobileHostedConnectionCoordinator();
    if (coordinator === null) return;
    const { nodeId } = reference;
    release = coordinator.retainPairingScope(nodeId, findTarget()!.environmentId);
    if (release !== null) void coordinator.acquireNode(nodeId);
  };

  const view = () => {
    const target = findTarget();
    const model = trustModel.read();
    const sessions = channelSessions.read();
    if (target === null || model === null || sessions === null) return null;
    const session = sessions.getMobileE2eeSessionState(target.environmentId);
    const number = session.presented?.display.safetyNumber;
    if (draft.comparisonAcknowledged && comparedNumber !== number) {
      draft = { ...draft, comparisonAcknowledged: false };
    }
    // Without a number the connection is only being made again, which says nothing about it.
    if (comparedNumber !== null && number !== undefined && comparedNumber !== number) {
      comparedNumber = null;
      numberChanged = true;
    }
    const recovery = model.deriveE2eeVerificationView({
      session,
      t: hubText(),
      draft,
      onDraftChange: (next) => {
        draft = next;
        changed();
      },
      onCompleted: () => undefined,
      now: () => Date.now(),
    });
    const requested = model.isE2eeApprovalRequested(session);
    return {
      target,
      model,
      session,
      recovery,
      requested,
      approvalRequested: requested && !requestNotSent,
      choosing: model.shouldShowE2eeApprovalScanner(recovery.stage),
    };
  };
  type View = NonNullable<ReturnType<typeof view>>;

  const read = () => {
    const current = view();
    const known = current?.target ?? findTarget();
    const loading = current === null && (known !== null || isDirectoryPending());
    const t = hubText();
    const base = {
      loading,
      words: {
        notTaken: t("verify.notTaken"),
        close: t("action.close"),
        noCamera: t("verify.noCamera"),
        copyNumber: t("verify.copyNumber"),
        notClosed: t("verify.notClosed"),
        requesting: t("verify.requesting"),
        verifying: t("verify.verifying"),
      },
      unavailable: current === null && !loading ? t("verify.missing") : null,
      path,
      title: t("verify.title"),
      machineLabel: known?.node.label ?? null,
      message: "",
      messageTone: "neutral" as const,
      busy: busy || draft.busy,
      error: error ?? draft.errorMessage,
      switchPathLabel: null,
      approval: null,
      cancelRequestLabel: null,
      safetyNumber: null,
      identities: [],
      fingerprint: null,
      comparison: null,
      confirmLabel: null,
      notes: [],
    };
    if (current === null) return base;
    const { model, recovery } = current;
    if (path === "approval") {
      const status = model.deriveE2eeApprovalRequestStatus({
        session: current.session,
        t,
        stage: recovery.stage,
        approvalRequested: current.approvalRequested,
      });
      return {
        ...base,
        message: status.message,
        messageTone: status.tone,
        switchPathLabel: current.choosing ? t("verify.recovery") : null,
        approval: current.choosing
          ? {
              title: t("verify.fast"),
              detail: t("verify.detail"),
              requestLabel: current.approvalRequested ? null : t("verify.request"),
              scanLabel: t("verify.scan"),
              canScan: current.approvalRequested,
            }
          : null,
        cancelRequestLabel: current.requested ? t("verify.cancel") : null,
        safetyNumber: status.comparison,
      };
    }
    const { presented, previouslyVerified } = recovery;
    const comparing = recovery.stage === "compare";
    return {
      ...base,
      title: recovery.title,
      message: recovery.message,
      error: numberChanged && comparing ? hubText()("verify.numberChanged") : base.error,
      switchPathLabel: current.choosing ? t("verify.useCode") : null,
      safetyNumber:
        comparing && presented !== null
          ? {
              groups: recovery.safetyNumberGroups,
              value: presented.safetyNumber,
              caption: recovery.safetyNumberCaption,
            }
          : null,
      identities:
        previouslyVerified === null || presented === null
          ? []
          : [
              { title: t("verify.previous"), ...previouslyVerified },
              { title: t("verify.current"), ...presented },
            ],
      fingerprint:
        recovery.stage === "enrollment-fingerprint"
          ? {
              label: t("verify.field"),
              placeholder: recovery.fingerprintPlaceholder,
              value: recovery.fingerprintValue,
              error: recovery.fingerprintError,
            }
          : null,
      comparison: comparing
        ? {
            affirmation: t("verify.affirm"),
            acknowledged: recovery.comparisonAcknowledged,
          }
        : null,
      confirmLabel: recovery.confirm?.label ?? null,
      notes: [recovery.nodeApprovalMessage, recovery.outcomeMessage],
    };
  };

  /** Runs a step the screen offers now. One at a time: a second tap is not a second step. */
  const step = async (
    offered: (current: View) => boolean,
    run: (current: View) => Promise<string | null>,
    after: { readonly saved?: () => void; readonly notConnected: string },
  ): Promise<void> => {
    const current = view();
    if (current === null || busy || draft.busy || !offered(current)) {
      throw new CeremonyError("not-offered", hubText()("verify.notOffered"));
    }
    busy = true;
    error = null;
    changed();
    try {
      const failure = await run(current);
      if (failure !== null) throw new CeremonyError("failed", failure);
      after.saved?.();
      const { nodeId, environmentId } = current.target;
      const connected = await readMobileHostedConnectionCoordinator()
        ?.reconnectNode(nodeId, environmentId)
        .catch(() => false);
      if (connected !== true) throw new CeremonyError("not-connected", after.notConnected);
    } catch (cause) {
      if (cause instanceof CeremonyError) error = cause.message;
      throw cause;
    } finally {
      busy = false;
      changed();
    }
  };

  return {
    read,
    /** The machine is held while anybody watches. */
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      if (stop === null) {
        stop = subscribeAll(
          [
            trustModel.subscribe,
            i18n.subscribe,
            subscribeChannelSessions,
            (next) => hostedHubStore.subscribe(next),
            subscribeHubLaunchState,
            subscribeMobileHostedModeAvailability,
          ],
          () => {
            hold();
            changed();
          },
        );
        hold();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        stop?.();
        stop = null;
        release?.();
        release = null;
      };
    },
    choosePath: (next: Path) => {
      if (view()?.choosing !== true)
        throw new CeremonyError("not-offered", hubText()("verify.notOffered"));
      path = next;
      error = null;
      numberChanged = false;
      changed();
    },
    requestApproval: () =>
      step(
        (current) => path === "approval" && current.choosing && !current.approvalRequested,
        ({ model, session }) => model.requestE2eeApproval(session, hubText()),
        {
          saved: () => {
            // Until a connection carries it.
            requestNotSent = true;
          },
          notConnected: hubText()("verify.requestSaved"),
        },
      ).then(() => {
        requestNotSent = false;
        changed();
      }),
    cancelRequest: () =>
      step(
        (current) => path === "approval" && current.requested,
        ({ model, session }) => model.cancelE2eeApprovalRequest(session, hubText()),
        {
          saved: () => {
            requestNotSent = false;
          },
          notConnected: hubText()("verify.cancelSaved"),
        },
      ),
    approveWithCode: (code: string) =>
      step(
        (current) => path === "approval" && current.choosing && current.approvalRequested,
        ({ model, session }) =>
          model.confirmE2eeApprovalQr({
            session,
            t: hubText(),
            payload: code,
            decidedAt: Date.now(),
          }),
        { notConnected: hubText()("verify.saved") },
      ),
    enterFingerprint: (value: string) => {
      const current = view();
      if (current === null || path !== "recovery" || busy || current.recovery.presented === null) {
        throw new CeremonyError("not-offered", hubText()("verify.notOffered"));
      }
      error = null;
      comparedNumber = null;
      numberChanged = false;
      current.recovery.onChangeFingerprint(value);
    },
    /** `shown` is the number on the screen the person answered on, which may be behind this one. */
    acknowledge: (shown: string, acknowledged: boolean) => {
      const current = view();
      if (path !== "recovery" || busy || current?.recovery.stage !== "compare") {
        throw new CeremonyError("not-offered", hubText()("verify.notOffered"));
      }
      if (shown !== current.recovery.presented?.safetyNumber) {
        numberChanged = true;
        changed();
        throw new CeremonyError("number-changed", hubText()("verify.numberChanged"));
      }
      comparedNumber = acknowledged ? shown : null;
      error = null;
      numberChanged = false;
      current.recovery.onAcknowledgeComparison(acknowledged);
    },
    confirm: async () => {
      if (view()?.recovery.stage === "compare" && numberChanged) {
        throw new CeremonyError("number-changed", hubText()("verify.numberChanged"));
      }
      await step(
        (current) => path === "recovery" && current.recovery.confirm !== null,
        async ({ recovery }) =>
          (await recovery.confirm?.run()) === true
            ? null
            : (draft.errorMessage ?? hubText()("verify.notOffered")),
        { notConnected: hubText()("verify.saved") },
      );
    },
    dismiss: () => {
      const target = findTarget();
      if (target !== null) {
        channelSessions.read()?.clearMobileE2eeTrustEvent(target.environmentId);
      }
    },
  };
}

type Ceremony = ReturnType<typeof createCeremony>;

/** The ceremonies whose screens are open, one for each machine. */
export function createCeremonies() {
  const open = new Map<string, { readonly ceremony: Ceremony; holders: number }>();
  const keyOf = ({ nodeId, environmentId }: HubMachineReference) =>
    `${nodeId}\u0000${environmentId}`;
  return {
    source: (reference: HubMachineReference) => {
      const key = keyOf(reference);
      const entry = open.get(key) ?? { ceremony: createCeremony(reference), holders: 0 };
      const { ceremony } = entry;
      return {
        read: ceremony.read,
        subscribe: (listener: () => void): (() => void) => {
          open.set(key, entry);
          entry.holders += 1;
          const stop = ceremony.subscribe(listener);
          return () => {
            stop();
            entry.holders -= 1;
            if (entry.holders === 0 && open.get(key) === entry) open.delete(key);
          };
        },
      };
    },
    /** The open screen's ceremony. A closed one offers no step. */
    require: (reference: HubMachineReference): Ceremony => {
      const entry = open.get(keyOf(reference));
      if (entry === undefined)
        throw new CeremonyError("not-offered", hubText()("verify.notOffered"));
      return entry.ceremony;
    },
    find: (reference: HubMachineReference): Ceremony | null =>
      open.get(keyOf(reference))?.ceremony ?? null,
  };
}
