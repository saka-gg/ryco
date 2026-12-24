import type { ListDefinition } from "./define.ts";
import type { ListDelta, OrderSplice } from "./protocol.ts";
import { endsInHalfPair } from "./json.ts";

type Item = { readonly id: string };
type Items = ReadonlyArray<Item>;

/** Structural equality of two JSON values, with identity as the fast path. */
export function jsonEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object") return false;
  if (left === null || right === null) return false;
  if (Array.isArray(left)) {
    return (
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => jsonEqual(value, right[index]))
    );
  }
  if (Array.isArray(right)) return false;
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  // A key holding `undefined` is absent in JSON.
  const keys = new Set([...Object.keys(leftRecord), ...Object.keys(rightRecord)]);
  for (const key of keys) if (!jsonEqual(leftRecord[key], rightRecord[key])) return false;
  return true;
}

/** The one contiguous edit that turns `previous`'s order into `next`'s. */
function orderSplice(previous: Items, next: Items): OrderSplice | null {
  const shortest = Math.min(previous.length, next.length);
  let start = 0;
  while (start < shortest && previous[start]!.id === next[start]!.id) start += 1;
  let end = 0;
  while (
    end < shortest - start &&
    previous[previous.length - 1 - end]!.id === next[next.length - 1 - end]!.id
  ) {
    end += 1;
  }
  const remove = previous.length - start - end;
  const insert = next.slice(start, next.length - end).map((item) => item.id);
  return remove === 0 && insert.length === 0 ? null : { at: start, remove, insert };
}

/**
 * The appends that turn `before` into `after`, or null when anything but the
 * appendable fields changed or one of them did not simply grow.
 */
function appendsBetween(
  before: Item,
  after: Item,
  appendable: ReadonlyArray<string>,
): ReadonlyArray<{ readonly id: string; readonly field: string; readonly text: string }> | null {
  if (appendable.length === 0) return null;
  const left = before as unknown as Record<string, unknown>;
  const right = after as unknown as Record<string, unknown>;
  const appends: Array<{ id: string; field: string; text: string }> = [];
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
    const from = left[key];
    const to = right[key];
    if (from === to) continue;
    if (appendable.includes(key) && typeof from === "string" && typeof to === "string") {
      if (!to.startsWith(from) || endsInHalfPair(from)) return null;
      appends.push({ id: after.id, field: key, text: to.slice(from.length) });
    } else if (!jsonEqual(from, to)) {
      return null;
    }
  }
  return appends;
}

/** What changed between two values of one list, or null when nothing did. */
export function diffList(
  previous: Items,
  next: Items,
  definition: Pick<ListDefinition, "appendable">,
): ListDelta | null {
  if (previous === next) return null;
  const splice = orderSplice(previous, next);
  const upsert: Item[] = [];
  const append: Array<{ id: string; field: string; text: string }> = [];
  // Rows that kept their position need no lookup by id.
  let previousById: Map<string, Item> | null = null;
  for (let index = 0; index < next.length; index += 1) {
    const item = next[index]!;
    const samePlace = previous[index];
    if (samePlace === item) continue;
    let before = samePlace?.id === item.id ? samePlace : undefined;
    if (before === undefined) {
      previousById ??= new Map(previous.map((entry) => [entry.id, entry]));
      before = previousById.get(item.id);
    }
    if (before === item) continue;
    if (before === undefined) {
      upsert.push(item);
      continue;
    }
    const appends = appendsBetween(before, item, definition.appendable);
    if (appends !== null) append.push(...appends);
    else if (!jsonEqual(before, item)) upsert.push(item);
  }
  if (splice === null && upsert.length === 0 && append.length === 0) return null;
  return {
    ...(upsert.length === 0 ? {} : { upsert }),
    ...(append.length === 0 ? {} : { append }),
    ...(splice === null ? {} : { splice }),
  };
}

/** The first id a list holds twice, which no delta could address. */
export function duplicateId(items: Items): string | null {
  const seen = new Set<string>();
  for (const { id } of items) {
    if (seen.has(id)) return id;
    seen.add(id);
  }
  return null;
}
