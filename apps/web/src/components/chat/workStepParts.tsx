// FILE: workStepParts.tsx
// Purpose: What a turn's header chips and its step rows share: the icon of each kind of call and
//          the way changed lines are written.
// Layer: Chat timeline
// Exports: STEP_ICON, STEP_LINE_CLASS_NAME, DiffStat

import {
  DotIcon,
  FileTextIcon,
  GlobeIcon,
  ImageIcon,
  PencilIcon,
  SearchIcon,
  ShieldCheckIcon,
  SparkleIcon,
  TerminalIcon,
  UsersIcon,
  WrenchIcon,
  type LucideIcon,
} from "lucide-react";

import type { ChapterStepKind } from "./workChapters.logic";

export const STEP_ICON: Record<ChapterStepKind, LucideIcon> = {
  think: SparkleIcon,
  search: SearchIcon,
  read: FileTextIcon,
  edit: PencilIcon,
  run: TerminalIcon,
  web: GlobeIcon,
  agent: UsersIcon,
  image: ImageIcon,
  declined: ShieldCheckIcon,
  tool: WrenchIcon,
  note: DotIcon,
};

/** A line of the timeline's work that opens something. */
export const STEP_LINE_CLASS_NAME =
  "flex w-fit max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-left text-[13px] leading-5 text-foreground/46 transition-colors duration-200 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70";

/** "+3 −1"; a side that changed nothing is left out. */
export function DiffStat(props: { readonly additions: number; readonly deletions: number }) {
  const { additions, deletions } = props;
  return (
    <span className="whitespace-pre tabular-nums">
      {additions > 0 ? <span className="text-success">+{additions}</span> : null}
      {additions > 0 && deletions > 0 ? " " : null}
      {deletions > 0 ? <span className="text-destructive">−{deletions}</span> : null}
    </span>
  );
}
