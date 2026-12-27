/**
 * One page of a list, newest first. The cursor names the last row shown, so a row that changes
 * between two pages is at worst shown twice, never lost.
 *
 * @module hubApps/newestFirst
 */
interface Row {
  readonly id: string;
  readonly updatedAt: string;
}

const compareNewestFirst = (left: Row, right: Row): number =>
  left.updatedAt === right.updatedAt
    ? left.id < right.id
      ? -1
      : left.id > right.id
        ? 1
        : 0
    : left.updatedAt > right.updatedAt
      ? -1
      : 1;

const encodeCursor = (row: Row): string =>
  Buffer.from(JSON.stringify([row.updatedAt, row.id]), "utf8").toString("base64url");

const decodeCursor = (cursor: string): Row | null => {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    return Array.isArray(value) &&
      value.length === 2 &&
      typeof value[0] === "string" &&
      typeof value[1] === "string"
      ? { updatedAt: value[0], id: value[1] }
      : null;
  } catch {
    return null;
  }
};

/** Null for a cursor no earlier page gave out. */
export const newestFirstPage = <T extends Row>(
  rows: ReadonlyArray<T>,
  input: { readonly limit: number; readonly cursor: string | undefined },
): { readonly items: ReadonlyArray<T>; readonly nextCursor: string | null } | null => {
  const after = input.cursor === undefined ? undefined : decodeCursor(input.cursor);
  if (after === null) return null;
  const sorted = rows
    .filter((row) => after === undefined || compareNewestFirst(after, row) < 0)
    .toSorted(compareNewestFirst);
  const items = sorted.slice(0, input.limit);
  const last = items.at(-1);
  return {
    items,
    nextCursor: sorted.length > items.length && last !== undefined ? encodeCursor(last) : null,
  };
};
