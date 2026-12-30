/** The patches of `scratchForge.ts`: the same change always reads the same, and nobody wrote it. */

export interface ForgeFile {
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
  readonly status?: "added" | "deleted" | "binary";
  /** The name it had before the change. */
  readonly from?: string;
}

const NAMES = ["invoice", "order", "customer", "price", "receipt", "voucher", "region", "total"];
const LINES: ReadonlyArray<(name: string, other: string, index: number) => string> = [
  (name, other) => `const ${name}Of = (${other}) => ${other}.${name};`,
  (name) => `  if (${name} === null) return undefined;`,
  (name, other, index) => `  const ${name} = await read("${other}", { limit: ${index} });`,
  (name, other) => `  // A ${name} without a ${other} is left out.`,
  () => "",
  (name, other) => `  return ${name}s.filter((entry) => entry.${other} !== undefined);`,
  (name) => `export function ${name}Label(entry: Entry): string {`,
  (name, other) =>
    `  logger.info("Read the ${name}s of this ${other}, and the ones that were moved to another ${other} since the last time", { ${name} });`,
  () => "}",
];

function codeLine(seed: number): string {
  const name = NAMES[(seed * 7) % NAMES.length] ?? "";
  const other = NAMES[(seed * 7 + 3) % NAMES.length] ?? "";
  return LINES[seed % LINES.length]?.(name, other, seed) ?? "";
}

/** The most lines one hunk adds, and what stands unchanged around them. */
const HUNK_LINES = 24;
const CONTEXT = 3;
const FIRST_LINE = 18;
const BETWEEN = 40;

function hunks(file: ForgeFile): string[] {
  const { additions, deletions, status } = file;
  if (status === "added" || status === "deleted") {
    const [sign, count] = status === "added" ? ["+", additions] : ["-", deletions];
    const range = status === "added" ? `-0,0 +1,${count}` : `-1,${count} +0,0`;
    return [
      `@@ ${range} @@`,
      ...Array.from({ length: count }, (_, index) => `${sign}${codeLine(index)}`),
    ];
  }
  const lines: string[] = [];
  const parts = Math.max(1, Math.ceil(Math.max(additions, deletions) / HUNK_LINES));
  let oldLine = FIRST_LINE;
  let newLine = FIRST_LINE;
  // Spread evenly, so that a file of few changes still has lines of both kinds.
  const share = (count: number, part: number) =>
    Math.floor((count * (part + 1)) / parts) - Math.floor((count * part) / parts);
  for (let part = 0; part < parts; part += 1) {
    const [added, removed] = [share(additions, part), share(deletions, part)];
    const context = (from: number) =>
      Array.from({ length: CONTEXT }, (_, index) => ` ${codeLine(from + index)}`);
    lines.push(
      `@@ -${oldLine},${removed + 2 * CONTEXT} +${newLine},${added + 2 * CONTEXT} @@ ${codeLine(6)}`,
      ...context(newLine),
      ...Array.from({ length: removed }, (_, index) => `-${codeLine(newLine + 90 + index)}`),
      ...Array.from({ length: added }, (_, index) => `+${codeLine(newLine + CONTEXT + index)}`),
      ...context(newLine + CONTEXT + added),
    );
    oldLine += removed + BETWEEN;
    newLine += added + BETWEEN;
  }
  return lines;
}

function patchOf(file: ForgeFile): string {
  const from = file.from ?? file.path;
  const head = [`diff --git a/${from} b/${file.path}`];
  if (file.status === "added") head.push("new file mode 100644");
  if (file.status === "deleted") head.push("deleted file mode 100644");
  if (file.from !== undefined) {
    head.push("similarity index 90%", `rename from ${from}`, `rename to ${file.path}`);
  }
  head.push("index 1111111..2222222 100644");
  if (file.status === "binary") {
    return [...head, `Binary files a/${from} and b/${file.path} differ`].join("\n");
  }
  return [
    ...head,
    file.status === "added" ? "--- /dev/null" : `--- a/${from}`,
    file.status === "deleted" ? "+++ /dev/null" : `+++ b/${file.path}`,
    ...hunks(file),
  ].join("\n");
}

export const forgeDiff = (files: ReadonlyArray<ForgeFile>): string => files.map(patchOf).join("\n");
