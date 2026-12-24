import * as Schema from "effect/Schema";

/**
 * How a feature declares what crosses the bridge between this core and the
 * native app. Every topic and command belongs to one feature; its wire name is
 * `<feature>.<key>`, so two features can never collide.
 *
 * Schemas here describe plain JSON: no transformations (dates are ISO strings,
 * brands are fine). `scripts/generate-swift.ts` turns them into Swift types and
 * refuses anything it cannot express.
 */
export type WireSchema = Schema.Codec<unknown, unknown>;

/** A keyed row: `id` is unique within its list and stable across updates. */
export type WireItemSchema = Schema.Codec<{ readonly id: string }, unknown>;

export interface ListDefinition<Item extends WireItemSchema = WireItemSchema> {
  readonly item: Item;
  /**
   * Top-level string fields that grow while text streams in. A value that
   * extends the previous one travels as the added text only.
   */
  readonly appendable: ReadonlyArray<string>;
}

export function list<Item extends WireItemSchema>(
  item: Item,
  options: { readonly appendable?: ReadonlyArray<keyof Item["Type"] & string> } = {},
): ListDefinition<Item> {
  return { item, appendable: options.appendable ?? [] };
}

export interface TopicDefinition<
  Params extends WireSchema = WireSchema,
  State extends WireSchema = WireSchema,
  Lists extends Readonly<Record<string, ListDefinition>> = Readonly<Record<string, ListDefinition>>,
> {
  readonly params: Params;
  /** Small and sent whole when it changes. Anything that grows belongs in a list. */
  readonly state: State;
  readonly lists: Lists;
}

export function topic<
  Params extends WireSchema,
  State extends WireSchema,
  const Lists extends Readonly<Record<string, ListDefinition>>,
>(definition: {
  readonly params: Params;
  readonly state: State;
  readonly lists: Lists;
}): TopicDefinition<Params, State, Lists> {
  return definition;
}

export interface CommandDefinition<
  Payload extends WireSchema = WireSchema,
  Result extends WireSchema = WireSchema,
  ErrorCode extends string = string,
> {
  readonly payload: Payload;
  readonly result: Result;
  /** The failures a caller handles by name. Anything else arrives as `internal`. */
  readonly errors: ReadonlyArray<ErrorCode>;
}

export function command<
  Payload extends WireSchema,
  Result extends WireSchema,
  const ErrorCode extends string = never,
>(definition: {
  readonly payload: Payload;
  readonly result: Result;
  readonly errors?: ReadonlyArray<ErrorCode>;
}): CommandDefinition<Payload, Result, ErrorCode> {
  return { ...definition, errors: definition.errors ?? [] };
}

export interface FeatureContract<
  Name extends string = string,
  Topics extends Readonly<Record<string, TopicDefinition>> = Readonly<
    Record<string, TopicDefinition>
  >,
  Commands extends Readonly<Record<string, CommandDefinition>> = Readonly<
    Record<string, CommandDefinition>
  >,
> {
  readonly name: Name;
  readonly topics: Topics;
  readonly commands: Commands;
}

export function defineFeature<
  const Name extends string,
  const Topics extends Readonly<Record<string, TopicDefinition>>,
  const Commands extends Readonly<Record<string, CommandDefinition>>,
>(
  name: Name,
  parts: { readonly topics: Topics; readonly commands: Commands },
): FeatureContract<Name, Topics, Commands> {
  return { name, ...parts };
}

/** For topics without parameters and commands without a payload or a result. */
export const Empty = Schema.Struct({});
