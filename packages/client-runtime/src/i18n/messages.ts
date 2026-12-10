/**
 * Message catalogs and how one message becomes text.
 *
 * A namespace's English catalog is a TypeScript object written `as const`, so its keys and each
 * message's placeholders are types: `t("row.title", { name })` fails typecheck when the key is
 * missing or a placeholder is left out. Translations are typed against it
 * ({@link TranslationCatalog}), so a locale missing a key fails typecheck too.
 *
 * The syntax is a deliberately small subset of ICU:
 * - `{name}` inserts a value; numbers are formatted for the reader's region.
 * - A plural message is an object of `Intl.PluralRules` categories, `{ one, other }` in English,
 *   and takes a `count`: `{ one: "{count} chat", other: "{count} chats" }`.
 * - `<tag>text</tag>` marks a span a rich call (`t.rich`) renders, e.g. as a link.
 */

export type PluralCategory = "zero" | "one" | "two" | "few" | "many" | "other";

/** A message whose wording depends on `count`. Every locale needs `other`. */
export type PluralMessage = { readonly other: string } & {
  readonly [Category in Exclude<PluralCategory, "other">]?: string;
};

export type SourceMessage = string | PluralMessage;

export interface SourceCatalog {
  readonly [key: string]: SourceMessage;
}

/** Every message of a source catalog, in another language. */
export type TranslationCatalog<Source extends SourceCatalog> = {
  readonly [Key in keyof Source]: Source[Key] extends string ? string : PluralMessage;
};

/** A value a placeholder takes. */
export type MessageValue = string | number;

type MessageText<Message> = Message extends string
  ? Message
  : Message extends PluralMessage
    ? Message[keyof Message] & string
    : never;

type Placeholders<Text extends string> = Text extends `${string}{${infer Name}}${infer Rest}`
  ? Name | Placeholders<Rest>
  : never;

type Tags<Text extends string> = Text extends `${string}<${infer Name}>${infer Rest}`
  ? (Name extends `/${string}` ? never : Name) | Tags<Rest>
  : never;

type PlaceholderNames<Message> =
  | Placeholders<MessageText<Message>>
  | (Message extends string ? never : "count");

export type MessageParams<Message> = {
  readonly [Name in PlaceholderNames<Message>]: Name extends "count" ? number : MessageValue;
};

/** A call's arguments after the key: none for a plain message, the params otherwise. */
export type MessageArgs<Message> = [PlaceholderNames<Message>] extends [never]
  ? []
  : [params: MessageParams<Message>];

/** Params of a rich call: placeholders take values or nodes, tags take a renderer. */
export type RichMessageParams<Message, Node> = {
  readonly [Name in PlaceholderNames<Message>]: Name extends "count" ? number : MessageValue | Node;
} & {
  readonly [Tag in Tags<MessageText<Message>>]: (chunks: string) => Node;
};

export type RichMessageArgs<Message, Node> = [
  PlaceholderNames<Message> | Tags<MessageText<Message>>,
] extends [never]
  ? []
  : [params: RichMessageParams<Message, Node>];

/**
 * One namespace of messages: an id and its English catalog. Translations live in each locale's
 * bundle under the same id (`messages/<locale>/index.ts`).
 */
export interface MessageNamespace<Id extends string, Source extends SourceCatalog> {
  readonly id: Id;
  readonly source: Source;
}

export function defineMessages<const Id extends string, const Source extends SourceCatalog>(
  id: Id,
  source: Source,
): MessageNamespace<Id, Source> {
  return { id, source };
}

/** What a message needs from the locale to format. */
export interface MessageFormatContext {
  readonly pluralCategory: (count: number) => PluralCategory;
  readonly formatNumber: (value: number) => string;
}

const PLACEHOLDER_PATTERN = /\{([A-Za-z0-9_]+)\}/gu;

function selectText(
  message: SourceMessage,
  params: Readonly<Record<string, unknown>> | undefined,
  context: MessageFormatContext,
): string {
  if (typeof message === "string") return message;
  const count = params?.count;
  if (typeof count !== "number") return message.other;
  // An exact 0 may have its own wording ("No chats") in any locale that writes one.
  if (count === 0 && message.zero !== undefined) return message.zero;
  return message[context.pluralCategory(count)] ?? message.other;
}

function renderValue(value: unknown, context: MessageFormatContext): string | null {
  if (typeof value === "number") return context.formatNumber(value);
  if (typeof value === "string") return value;
  return null;
}

/**
 * A message as text. A placeholder without a value stays as written (`{name}`), so a mistake is
 * visible instead of silently empty. Plain strings return as they are.
 */
export function formatMessage(
  message: SourceMessage,
  params: Readonly<Record<string, unknown>> | undefined,
  context: MessageFormatContext,
): string {
  const text = selectText(message, params, context);
  if (params === undefined || !text.includes("{")) return text;
  return text.replace(
    PLACEHOLDER_PATTERN,
    (whole, name: string) => renderValue(params[name], context) ?? whole,
  );
}

const RICH_PATTERN = /<([A-Za-z][A-Za-z0-9_]*)>(.*?)<\/\1>|\{([A-Za-z0-9_]+)\}/gsu;

/**
 * A message as parts, for rich text: strings, and whatever the params' nodes and tag renderers
 * return. Tags do not nest; their content is plain text with placeholders.
 */
export function formatRichMessage<Node>(
  message: SourceMessage,
  params: Readonly<Record<string, unknown>> | undefined,
  context: MessageFormatContext,
): Array<string | Node> {
  const text = selectText(message, params, context);
  const parts: Array<string | Node> = [];
  let last = 0;
  for (const match of text.matchAll(RICH_PATTERN)) {
    const index = match.index;
    if (index > last) parts.push(text.slice(last, index));
    last = index + match[0].length;
    const [whole, tag, inner, placeholder] = match;
    if (tag !== undefined) {
      const render = params?.[tag];
      const chunks = formatMessage(inner ?? "", params, context);
      parts.push(
        typeof render === "function" ? (render as (chunks: string) => Node)(chunks) : chunks,
      );
      continue;
    }
    const value = placeholder === undefined ? undefined : params?.[placeholder];
    const rendered = renderValue(value, context);
    if (rendered !== null) parts.push(rendered);
    else if (value === undefined || value === null) parts.push(whole);
    else parts.push(value as Node);
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}
