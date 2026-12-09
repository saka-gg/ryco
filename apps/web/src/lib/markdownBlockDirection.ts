import {
  containsRtlText,
  dominantTextDirection,
  type TextDirection,
} from "@ryco/shared/textDirection";

/** The part of a hast node this plugin reads and writes. */
export interface DirectionHastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: DirectionHastNode[];
}

/** Blocks whose own prose decides their direction. */
const DIRECTION_OWNER_TAGS = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "th", "td"]);
/** Blocks that follow the majority of the blocks they hold (list markers, quote borders). */
const DIRECTION_CONTAINER_TAGS = new Set(["ul", "ol", "blockquote"]);
/**
 * Not prose: code keeps left-to-right order (the stylesheet isolates it), and
 * a table keeps its columns in source order while each cell takes its own
 * direction.
 */
const NON_PROSE_TAGS = new Set(["pre", "code", "table", "script", "style"]);

function setDirection(node: DirectionHastNode, direction: TextDirection): void {
  node.properties = { ...node.properties, dir: direction };
}

/** A GFM autolink names its own address: it adds no prose to the block. */
function isAutolink(node: DirectionHastNode): boolean {
  const href = node.properties?.href;
  const label = node.children?.length === 1 ? node.children[0] : undefined;
  if (typeof href !== "string" || label?.type !== "text" || !label.value) return false;
  return (
    href === label.value || href === `http://${label.value}` || href === `mailto:${label.value}`
  );
}

function ownsDirection(node: DirectionHastNode): boolean {
  return (
    node.tagName !== undefined &&
    (DIRECTION_OWNER_TAGS.has(node.tagName) || DIRECTION_CONTAINER_TAGS.has(node.tagName))
  );
}

/**
 * A block's own prose, one space between inline nodes so identifiers in
 * separate nodes stay separate words. Nested blocks decide for themselves, and
 * code, tables and autolinks are not prose, so all of them are skipped.
 */
function collectOwnText(node: DirectionHastNode, parts: string[]): void {
  for (const child of node.children ?? []) {
    if (child.type === "text") {
      if (child.value) parts.push(child.value);
      continue;
    }
    if (child.type !== "element" || !child.tagName) continue;
    if (NON_PROSE_TAGS.has(child.tagName) || ownsDirection(child)) continue;
    if (child.tagName === "a" && isAutolink(child)) continue;
    collectOwnText(child, parts);
  }
}

function majority(directions: readonly TextDirection[]): TextDirection | undefined {
  if (directions.length === 0) return undefined;
  let rtl = 0;
  for (const direction of directions) if (direction === "rtl") rtl += 1;
  return rtl * 2 > directions.length ? "rtl" : "ltr";
}

/** Sets `dir` on every block under `node` and returns the direction `node` resolved to. */
function resolveDirections(node: DirectionHastNode): TextDirection | undefined {
  if (node.type !== "element" && node.type !== "root") return undefined;
  if (node.tagName !== undefined && NON_PROSE_TAGS.has(node.tagName) && node.tagName !== "table") {
    return undefined;
  }
  const childDirections: TextDirection[] = [];
  for (const child of node.children ?? []) {
    const direction = resolveDirections(child);
    if (direction) childDirections.push(direction);
  }
  if (node.tagName === undefined) return undefined;
  if (DIRECTION_OWNER_TAGS.has(node.tagName)) {
    const parts: string[] = [];
    collectOwnText(node, parts);
    // A loose list item or a cell holding only nested blocks follows them.
    const direction = dominantTextDirection(parts.join(" ")) ?? majority(childDirections);
    if (direction) setDirection(node, direction);
    return direction;
  }
  if (DIRECTION_CONTAINER_TAGS.has(node.tagName)) {
    const direction = majority(childDirections);
    if (direction) setDirection(node, direction);
    return direction;
  }
  return undefined;
}

function subtreeContainsRtlText(node: DirectionHastNode): boolean {
  if (node.type === "text") return node.value !== undefined && containsRtlText(node.value);
  return node.children?.some(subtreeContainsRtlText) ?? false;
}

/**
 * Gives every prose block (paragraph, heading, list item, table cell) the
 * direction of its own dominant script, so a Persian paragraph that opens with
 * a Latin name still reads right to left and an English paragraph of the same
 * reply stays left to right. Lists and quotes follow the majority of their
 * blocks, so markers and borders sit on the side the text starts from.
 *
 * Each top-level block decides on its own, and one with no right-to-left text
 * is left untouched: left-to-right replies render exactly as before and cost a
 * single scan, and a stream's block-by-block parse annotates the same blocks a
 * single parse does.
 */
export function rehypeBlockDirection() {
  return (tree: DirectionHastNode, file: { value?: unknown }) => {
    if (typeof file.value === "string" && !containsRtlText(file.value)) return;
    for (const child of tree.children ?? []) {
      if (subtreeContainsRtlText(child)) resolveDirections(child);
    }
  };
}
