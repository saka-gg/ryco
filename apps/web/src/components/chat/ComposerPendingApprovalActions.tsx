import type { ApprovalResponseIdentity, EnvironmentId } from "@ryco/contracts";
import {
  ORCHESTRATION_WS_METHODS,
  type ApprovalRequestId,
  type ProviderApprovalDecision,
} from "@ryco/contracts";
import { memo } from "react";
import { useHostedRpcCapability } from "../../hostedHub/capabilities";
import { useHostedHubStore } from "../../hostedHub/state";
import { hostedCapabilityCopy, hostedSwitchTargetLabel } from "../../hostedHub/switchTarget";
import { Button } from "../ui/button";

interface ComposerPendingApprovalActionsProps {
  /** The environment the approval belongs to; `null` for the routed node. */
  environmentId: EnvironmentId | null;
  requestId: ApprovalRequestId;
  approvalIdentity?: ApprovalResponseIdentity | undefined;
  isResponding: boolean;
  /**
   * `inline`: all four as buttons (the frozen phone tier). `card`: Deny and Allow, small, for a
   * request answered outside its thread; the thread itself offers the rest.
   */
  layout: "inline" | "card";
  onRespondToApproval: (
    requestId: ApprovalRequestId,
    decision: ProviderApprovalDecision,
    approvalIdentity?: ApprovalResponseIdentity,
  ) => Promise<void>;
}

/**
 * Whether an approval can be decided now, and why not. A decision reaches the node at once or not at
 * all: it is never queued, so it waits disabled while the connection is not ready.
 */
export function useApprovalAvailability(environmentId: EnvironmentId | null): {
  readonly allowed: boolean;
  readonly unavailableReason: string | null;
} {
  const capability = useHostedRpcCapability(
    ORCHESTRATION_WS_METHODS.dispatchCommand,
    environmentId,
  );
  const label = useHostedHubStore((state) => hostedSwitchTargetLabel(state, environmentId));
  return {
    allowed: capability.allowed,
    unavailableReason: capability.allowed ? null : hostedCapabilityCopy(capability, label),
  };
}

export const ComposerPendingApprovalActions = memo(function ComposerPendingApprovalActions({
  environmentId,
  requestId,
  approvalIdentity,
  isResponding,
  layout,
  onRespondToApproval,
}: ComposerPendingApprovalActionsProps) {
  const { allowed, unavailableReason } = useApprovalAvailability(environmentId);
  const disabled = isResponding || !allowed;
  const respond = (decision: ProviderApprovalDecision) =>
    void onRespondToApproval(requestId, decision, approvalIdentity);

  const size = layout === "card" ? "xs" : "sm";
  const decline = (
    <Button
      size={size}
      variant="destructive-outline"
      disabled={disabled}
      title={unavailableReason ?? undefined}
      onClick={() => respond("decline")}
    >
      {layout === "card" ? "Deny" : "Decline"}
    </Button>
  );
  const approve = (
    <Button
      size={size}
      variant="default"
      disabled={disabled}
      title={unavailableReason ?? undefined}
      onClick={() => respond("accept")}
    >
      {layout === "card" ? "Allow" : "Approve once"}
    </Button>
  );

  if (layout === "card") {
    return (
      <>
        {decline}
        {approve}
      </>
    );
  }

  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        disabled={disabled}
        title={unavailableReason ?? undefined}
        onClick={() => respond("cancel")}
      >
        Cancel turn
      </Button>
      {decline}
      <Button
        size="sm"
        variant="outline"
        disabled={disabled}
        title={unavailableReason ?? undefined}
        onClick={() => respond("acceptForSession")}
      >
        Always allow this session
      </Button>
      {approve}
    </>
  );
});
