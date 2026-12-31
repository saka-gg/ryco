// FILE: ChapterStepDetail.tsx
// Purpose: What an opened step shows under its line: the command and what it printed, the diff
//          it made, or the call's own words, as one quiet block of code.
// Layer: Web chat timeline row
// Exports: ChapterStepDetail

import type { EnvironmentId } from "@ryco/contracts";

import type { WorkLogEntry } from "../../session-logic";
import { cn } from "~/lib/utils";
import { MessageCopyButton } from "./MessageCopyButton";
import {
  classifyChapterStep,
  extractFilePathFromDetail,
  workEntryRawCommand,
  type ChapterStepKind,
} from "./workChapters.logic";
import { useWorkEntryOutput, WorkEntryOutputStatus } from "./workEntryOutput";

export function ChapterStepDetail(props: {
  id: string;
  entry: WorkLogEntry;
  routeThreadKey: string;
  environmentId: EnvironmentId;
}) {
  const { entry } = props;
  const { fullOutput, output, exitCode } = useWorkEntryOutput(
    entry,
    props.environmentId,
    props.routeThreadKey,
  );
  const kind = classifyChapterStep(entry);
  const head = stepHead(entry, kind);
  // The step's line names the exit code it knows; only a stored output can bring another.
  const exit =
    exitCode !== undefined && exitCode !== 0 && exitCode !== entry.exitCode
      ? `Exit code ${exitCode}`
      : null;
  const printed = output.trimEnd();
  const text = [head, printed, exit].filter(Boolean).join("\n");
  const showsDiff = kind === "edit" && /^[+-]/mu.test(printed);

  return (
    <div
      id={props.id}
      className="group/detail relative mt-2 text-xs leading-5 text-muted-foreground"
    >
      {text ? (
        <>
          <pre
            data-work-entry-detail="true"
            // Prose (a notice, a tool's own words) wraps; code keeps its lines.
            className={cn(
              "overflow-x-auto overflow-y-hidden rounded-[10px] bg-foreground/4.5 px-3 py-2 font-mono",
              printed || kind === "run" ? "whitespace-pre" : "whitespace-pre-wrap wrap-anywhere",
            )}
          >
            {showsDiff ? <DiffLines text={text} /> : text}
          </pre>
          <MessageCopyButton
            text={text}
            size="icon-xs"
            variant="ghost"
            ariaLabel="Copy step details"
            className="absolute top-1.5 right-1.5 bg-background/80 text-muted-foreground opacity-0 transition-opacity duration-200 group-hover/detail:opacity-100 focus-visible:opacity-100"
          />
        </>
      ) : fullOutput.status === "loading" ? null : (
        <p>No output was captured.</p>
      )}
      <WorkEntryOutputStatus fullOutput={fullOutput} />
    </div>
  );
}

/** What was asked of the tool, in full: the step's line may cut it short. */
function stepHead(entry: WorkLogEntry, kind: ChapterStepKind): string | null {
  const command = workEntryRawCommand(entry);
  const detail = entry.detail?.trim() || null;
  if (command) {
    // The detail mostly repeats the command; anything else it says is worth its line.
    const repeats = !detail || detail.includes(command) || command.includes(detail);
    return repeats ? `$ ${command}` : `$ ${command}\n${detail}`;
  }
  if (kind === "edit" && entry.changedFiles && entry.changedFiles.length > 0) {
    return entry.changedFiles.join("\n");
  }
  return (kind === "read" && detail && extractFilePathFromDetail(detail)) || detail;
}

function DiffLines({ text }: { text: string }) {
  // Lines of one output never move, so their index names them.
  return text.split("\n").map((line, index) => (
    <span
      key={index}
      className={cn(
        "block min-h-5",
        line.startsWith("+") && "text-success",
        line.startsWith("-") && "text-destructive",
      )}
    >
      {line}
    </span>
  ));
}
