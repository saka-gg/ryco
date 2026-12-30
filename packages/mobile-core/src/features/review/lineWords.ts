import type { Commenting } from "./diffSchema.ts";
import { diffWords } from "./diffWire.ts";
import type { DiffAnchor } from "./model/diffDocument.ts";

/** "Line 24", "Old lines 3–5", or both ends where they are on two sides. */
export function linesLabel(from: DiffAnchor, to: DiffAnchor): string {
  const t = diffWords();
  const one = ({ side, line }: DiffAnchor) =>
    t(side === "left" ? "line.oldOne" : "line.one", { line: String(line) });
  if (from.side !== to.side) return `${one(from)} – ${one(to)}`;
  if (from.line === to.line) return one(from);
  return t(from.side === "left" ? "line.oldMany" : "line.many", {
    from: String(from.line),
    to: String(to.line),
  });
}

/** The same words with their places left open, for a selection the core does not hear of. */
export function lineWords(): (typeof Commenting)["Type"] {
  const t = diffWords();
  const range = { from: "{from}", to: "{to}" };
  return {
    line: t("line.one", { line: "{line}" }),
    lines: t("line.many", range),
    oldLine: t("line.oldOne", { line: "{line}" }),
    oldLines: t("line.oldMany", range),
    comment: t("line.comment"),
    clear: t("line.clear"),
    hint: t("line.hint"),
  };
}
