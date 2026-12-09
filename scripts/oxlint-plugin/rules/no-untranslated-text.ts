import * as Option from "effect/Option";
import { defineRule, type ESTree } from "vite-plus/lint/plugins";

import { getPropertyName, unwrapExpression } from "../utils.ts";

/**
 * Text a person reads must come from a message catalog (`useTranslation`, docs/i18n.md) in the
 * files the interface language covers. The root lint config turns this rule on for those files
 * only (`TRANSLATED_UI_FILES` in vite.config.ts), so a converted surface cannot regress; the
 * report script (`bun run i18n:report`) runs it on every web file to count what is left.
 *
 * Without types the rule reads shapes: JSX text, a string or template in a JSX child, and a string
 * given to a copy-like prop or object key (`aria-label`, `title`, `placeholder`, `label`, anything
 * ending in `Label`, `Title`, `Description`, ...), through `?:` and `&&`. Text without a letter,
 * and the few words every language keeps (`LANGUAGE_NEUTRAL_TEXT`), pass. For anything else that
 * really is not prose (a sample glyph, a product name), disable the rule on that line and say why.
 */

/** Words every locale shows as they are: product names and key caps. */
const LANGUAGE_NEUTRAL_TEXT = new Set(["Ryco", "Esc", "Aa", "Ag", "MCP", "SSH", "JSON"]);

const COPY_ATTRIBUTE_NAMES = new Set([
  "aria-label",
  "aria-description",
  "aria-placeholder",
  "aria-roledescription",
  "aria-valuetext",
  "alt",
  "title",
  "placeholder",
  "label",
  "description",
  "tooltip",
  "caption",
  "heading",
  "message",
  "subtitle",
]);
const COPY_NAME_SUFFIX_PATTERN =
  /[a-z](?:Label|Title|Description|Placeholder|Text|Message|Tooltip|Caption|Heading)$/u;
const LETTER_PATTERN = /\p{L}/u;
const TEST_FILE_PATTERN = /\.(?:test|spec|browser)\.[cm]?[jt]sx?$/u;

const MESSAGE =
  "Untranslated text: add it to the namespace's English catalog and read it with t(...) (docs/i18n.md).";

const isCopyName = (name: string) =>
  COPY_ATTRIBUTE_NAMES.has(name) || COPY_NAME_SUFFIX_PATTERN.test(name);

/** Whether a piece of literal text is prose someone would translate. */
export const isTranslatableText = (text: string) =>
  text
    .split(/[\s\p{P}\p{S}\p{N}]+/u)
    .some((word) => LETTER_PATTERN.test(word) && !LANGUAGE_NEUTRAL_TEXT.has(word));

/**
 * The literal text nodes an expression shows: a string, a template's fixed parts, and the
 * branches of `?:`, `&&`, `||` and `??`.
 */
function shownLiterals(node: unknown): ESTree.Node[] {
  const expression = Option.getOrUndefined(unwrapExpression(node));
  if (expression === undefined) return [];
  switch (expression.type) {
    case "Literal":
      return typeof expression.value === "string" && isTranslatableText(expression.value)
        ? [expression]
        : [];
    case "TemplateLiteral":
      return expression.quasis.some((quasi) => isTranslatableText(quasi.value.cooked ?? ""))
        ? [expression]
        : [];
    case "ConditionalExpression":
      return [...shownLiterals(expression.consequent), ...shownLiterals(expression.alternate)];
    case "LogicalExpression":
      // `a && "text"` shows only the right side; `a ?? "text"` and `a || "text"` either one.
      return expression.operator === "&&"
        ? shownLiterals(expression.right)
        : [...shownLiterals(expression.left), ...shownLiterals(expression.right)];
    default:
      return [];
  }
}

const attributeName = (node: ESTree.JSXAttribute) =>
  node.name.type === "JSXIdentifier" ? node.name.name : undefined;

export default defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description: "Require text a person reads to come from a message catalog in translated UI.",
    },
  },
  createOnce(context) {
    const report = (node: ESTree.Node) => context.report({ node, message: MESSAGE });
    return {
      before: () => !TEST_FILE_PATTERN.test(context.filename.replaceAll("\\", "/")),
      JSXText(node) {
        if (isTranslatableText(node.value)) report(node);
      },
      JSXExpressionContainer(node) {
        const parent = node.parent;
        if (parent?.type !== "JSXElement" && parent?.type !== "JSXFragment") return;
        for (const literal of shownLiterals(node.expression)) report(literal);
      },
      JSXAttribute(node) {
        const name = attributeName(node);
        if (name === undefined || !isCopyName(name) || node.value === null) return;
        const value =
          node.value.type === "JSXExpressionContainer" ? node.value.expression : node.value;
        for (const literal of shownLiterals(value)) report(literal);
      },
      Property(node) {
        if (node.computed || node.kind !== "init") return;
        const name = Option.getOrUndefined(getPropertyName(node.key));
        if (name === undefined || !isCopyName(name)) return;
        for (const literal of shownLiterals(node.value)) report(literal);
      },
    };
  },
});
