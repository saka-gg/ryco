import type {
  CommandDefinition,
  FeatureContract,
  ListDefinition,
  TopicDefinition,
} from "./define.ts";

export interface TopicValue<Topic extends TopicDefinition> {
  readonly state: Topic["state"]["Type"];
  readonly lists: {
    readonly [Name in keyof Topic["lists"]]: ReadonlyArray<
      Topic["lists"][Name] extends ListDefinition<infer Item> ? Item["Type"] : never
    >;
  };
}

/**
 * Where a topic's value comes from. The bridge calls `read` after `onChange`,
 * at most once per frame, and works out what changed itself, so a source only
 * has to say "maybe different". Keeping unchanged row objects identical between
 * reads is what makes a large list cheap.
 */
export interface TopicSource<Topic extends TopicDefinition> {
  readonly read: () => TopicValue<Topic>;
  /** Starts whatever the topic needs (store subscriptions, a server stream). Returns the stop. */
  readonly subscribe: (onChange: () => void) => () => void;
}

export interface CommandContext {
  /** Aborted when the host cancels the command. */
  readonly signal: AbortSignal;
}

/** A failure the command declared; the host receives its code as a typed case. */
export class CommandFailure<Code extends string = string> extends Error {
  readonly code: Code;

  constructor(code: Code, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "CommandFailure";
    this.code = code;
  }
}

/** A `CommandFailure` whose code the command's contract lists. */
export function failureOf<Command extends CommandDefinition>(_definition: Command) {
  return (
    code: Command["errors"][number],
    message: string,
    cause?: unknown,
  ): CommandFailure<Command["errors"][number]> =>
    new CommandFailure(code, message, cause === undefined ? undefined : { cause });
}

export interface FeatureHandlers<Contract extends FeatureContract> {
  readonly topics: {
    readonly [Key in keyof Contract["topics"]]: (
      params: Contract["topics"][Key]["params"]["Type"],
    ) => TopicSource<Contract["topics"][Key]>;
  };
  readonly commands: {
    readonly [Key in keyof Contract["commands"]]: (
      payload: Contract["commands"][Key]["payload"]["Type"],
      context: CommandContext,
    ) =>
      | Contract["commands"][Key]["result"]["Type"]
      | Promise<Contract["commands"][Key]["result"]["Type"]>;
  };
}

/** A contract with its handlers, types erased for the server. */
export interface Feature {
  readonly contract: FeatureContract;
  readonly topics: Readonly<Record<string, (params: unknown) => TopicSource<TopicDefinition>>>;
  readonly commands: Readonly<
    Record<string, (payload: unknown, context: CommandContext) => unknown>
  >;
}

/** Binds handlers to a contract. The compiler rejects a missing or extra one. */
export function implementFeature<Contract extends FeatureContract>(
  contract: Contract,
  handlers: FeatureHandlers<Contract>,
): Feature {
  return {
    contract,
    topics: handlers.topics as unknown as Feature["topics"],
    commands: handlers.commands as unknown as Feature["commands"],
  };
}
