// FILE: workEntryOutput.tsx
// Purpose: What a tool call printed, for the panels that open under its row: the stored output
//          when the thread window only sent a preview, and the line that says how complete it is.
// Layer: Web chat timeline
// Exports: useWorkEntryOutput, WorkEntryOutputStatus

import type { EnvironmentId } from "@ryco/contracts";
import { parseScopedThreadKey } from "@ryco/client-runtime/scoped";

import type { WorkLogEntry } from "../../session-logic";
import {
  type ActivityPayloadOutput,
  useActivityPayloadOutput,
} from "../../rpc/useActivityPayloadOutput";

const ANSI_SGR_RE = new RegExp(String.raw`\u001b\[[0-9;]*m`, "g");

/** The call's output without terminal colours, and its exit code. Fetches while mounted. */
export function useWorkEntryOutput(
  entry: WorkLogEntry,
  environmentId: EnvironmentId,
  routeThreadKey: string,
): { fullOutput: ActivityPayloadOutput; output: string; exitCode: number | undefined } {
  // A window sends large tool payloads as previews; an open panel reads the stored one.
  const fullOutput = useActivityPayloadOutput({
    environmentId,
    threadId: parseScopedThreadKey(routeThreadKey)?.threadId ?? null,
    activityId: entry.outputPreviewActivityId ?? null,
    payloadBytes: entry.outputPreviewBytes ?? null,
  });
  const output = fullOutput.output ?? entry.output ?? "";
  return {
    fullOutput,
    output: output.replace(ANSI_SGR_RE, ""),
    exitCode: fullOutput.exitCode ?? entry.exitCode,
  };
}

/** How complete the panel's output is, when the window only sent a preview of it. */
export function WorkEntryOutputStatus(props: { fullOutput: ActivityPayloadOutput }) {
  const { fullOutput } = props;
  if (fullOutput.status === "loading") {
    return (
      <p
        data-work-entry-output-status="loading"
        className="text-[11px] italic text-muted-foreground/45"
      >
        Loading full output…
      </p>
    );
  }
  if (fullOutput.status === "error") {
    return (
      <p
        data-work-entry-output-status="error"
        className="flex items-center gap-2 text-[11px] text-muted-foreground/60"
      >
        <span>Showing a preview. The full output could not be loaded.</span>
        <button
          type="button"
          className="rounded px-1 text-foreground/80 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
          onClick={(event) => {
            event.stopPropagation();
            fullOutput.retry();
          }}
        >
          Retry
        </button>
      </p>
    );
  }
  if (fullOutput.status === "loaded" && fullOutput.truncated) {
    return (
      <p
        data-work-entry-output-status="truncated"
        className="text-[11px] italic text-muted-foreground/45"
      >
        This output is too large to show in full.
      </p>
    );
  }
  return null;
}
