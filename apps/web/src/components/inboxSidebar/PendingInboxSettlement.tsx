import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import { useEffect, useRef, useState } from "react";

import { retainWorkspaceInteraction } from "../../environments/retainWorkspaceInteraction";
import { useEvent } from "../../hooks/useEvent";
import { dispatchThreadSettlement } from "../../threadLifecycleCommands";
import { toastManager } from "../ui/toast";
import type { InboxSidebarRow } from "./inboxSidebarModel";

const TIMEOUT_MESSAGE = "The owning device did not connect in time. Try again.";

/**
 * Mounted only for a press on a dormant machine. Hold the owning environment
 * without selecting it, and wait for the live Inbox model to authorize the
 * same action. Leaving the row cancels the wait. Never retry a sent command.
 */
export function PendingInboxSettlement({
  initial,
  row,
  onFinish,
}: {
  readonly initial: InboxSidebarRow;
  readonly row: InboxSidebarRow | undefined;
  readonly onFinish: () => void;
}) {
  const started = useRef(false);
  const sent = useRef<Promise<boolean> | null>(null);
  const [deadline] = useState(() => Date.now() + 15_000);
  const finish = useEvent(onFinish);
  const fail = useEvent((description: string) => {
    if (started.current) return;
    started.current = true;
    toastManager.add({ type: "error", title: "Could not update thread", description });
    finish();
  });

  useEffect(() => {
    const release = retainWorkspaceInteraction(initial.environmentId);
    const timer = window.setTimeout(() => fail(TIMEOUT_MESSAGE), deadline - Date.now());
    return () => {
      window.clearTimeout(timer);
      // The row may already have moved before the RPC acknowledgement.
      if (sent.current) void sent.current.then(release, release);
      else release();
    };
  }, [initial.environmentId, deadline, fail]);

  useEffect(() => {
    if (started.current) return;
    if (!row || row.settled !== initial.settled) {
      // The row left the list or another client already performed the action.
      finish();
      return;
    }
    // On wake the shell may publish before a suspended timer runs.
    if (Date.now() >= deadline) {
      fail(TIMEOUT_MESSAGE);
      return;
    }
    if (row.connectForSettlement) return;
    if (!row.settlementActionEnabled || !row.mutationEnabled) {
      fail(row.settlementDisabledReason ?? "The owning device is not ready.");
      return;
    }
    started.current = true;
    sent.current = dispatchThreadSettlement(
      scopeThreadRef(initial.environmentId, initial.threadId),
      !initial.settled,
    );
    void sent.current.finally(finish);
  }, [initial, row, deadline, fail, finish]);

  return null;
}
