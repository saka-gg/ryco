import { changeRequestFileTier, type ChangeRequestFileTier } from "./fileOrder.ts";

export const GUIDE_SECTIONS = ["sensitive", "behavior", "tests", "mechanical"] as const;
export type GuideSection = (typeof GUIDE_SECTIONS)[number];
export interface GuideAnchor {
  readonly line: number;
  readonly side: "left" | "right";
}
export interface GuideStop {
  readonly path: string;
  readonly line?: number;
  readonly side?: "left" | "right";
  readonly additions: number;
  readonly deletions: number;
}
export interface GuideRevision {
  readonly head: string;
  readonly base: string | null;
  readonly target: string | null;
  readonly commit: string | null;
}
export interface ReviewGuideSnapshot {
  readonly revision: GuideRevision;
  readonly sections: ReadonlyMap<GuideSection, ReadonlyArray<GuideStop>>;
}

type GuideFile = Pick<GuideStop, "path" | "additions" | "deletions"> & {
  readonly tier?: ChangeRequestFileTier;
};

// A reading order based on file names, never a claim about the safety of a patch.
export function guideSectionOf(file: GuideFile): GuideSection {
  const tier = file.tier ?? changeRequestFileTier(file.path);
  if (tier === "test") return "tests";
  if (tier === "generated" || tier === "docs" || file.additions + file.deletions === 0)
    return "mechanical";
  if (
    /(?:^|[/._-])(?:auth(?:entication|orization)?|permissions?|secrets?|payments?|migrations?|schema|sessions?|security|crypto|persistence|billing|workflows)(?:[/._-]|$)/iu.test(
      file.path,
    )
  )
    return "sensitive";
  return "behavior";
}

/**
 * Each reader supplies its own parser's first visible change. Keep the original reading
 * order within a section, and never retain the patch, parsed rows or source file objects.
 */
export function buildReviewGuide<File extends GuideFile>(
  revision: GuideRevision,
  files: ReadonlyArray<File>,
  firstChange: (file: File) => GuideAnchor | null,
): ReviewGuideSnapshot {
  const sections = new Map<GuideSection, GuideStop[]>();
  for (const file of files) {
    const section = guideSectionOf(file);
    const entries = sections.get(section) ?? [];
    const location = firstChange(file);
    entries.push({
      path: file.path,
      ...(location && Number.isSafeInteger(location.line) && location.line > 0
        ? { line: location.line, side: location.side }
        : {}),
      additions: file.additions,
      deletions: file.deletions,
    });
    sections.set(section, entries);
  }
  return { revision, sections };
}

/** A retarget can change lines without a push. Callers also match the displayed patch. */
export function sameGuideRevision(previous: GuideRevision, revision: GuideRevision): boolean {
  return (
    previous.head === revision.head &&
    previous.base === revision.base &&
    previous.target === revision.target &&
    previous.commit === revision.commit
  );
}
