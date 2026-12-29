/**
 * The tool catalogue as `tools/list` sends it, on both Agent Control endpoints. Every byte of it
 * is in the calling model's context for a whole session, so it leaves out what tells the model
 * nothing: the length bounds of identifiers.
 *
 * An identifier is copied from an earlier answer or is the caller's own short idempotency key,
 * never text written to a length, and the server does not validate calls against these schemas:
 * each tool decodes its arguments with its contract schema, which keeps every bound it has.
 * Bounds that guide what a caller writes (titles, prompts, paths, numbers, array sizes) stay.
 *
 * A leaf module: both listeners load it, and it imports nothing.
 *
 * @module agentControl/Mcp/advertisedSchema
 */

type JsonSchema = Readonly<Record<string, unknown>>;

/** `threadId`, `messageIds`, `udid`, `expectedAttachedDeviceUdid`, and the opaque tokens. */
const IDENTIFIER_PROPERTY = /(?:Ids?|[uU]did)$|^(?:id|node|cursor|version)$/;

const isObject = (value: unknown): value is JsonSchema =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `schema` without identifier length bounds; the same object when it has none. */
const compact = (schema: unknown, identifier: boolean): unknown => {
  if (!isObject(schema)) return schema;
  let next: Record<string, unknown> | undefined;
  const set = (key: string, value: unknown) => {
    next ??= { ...schema };
    next[key] = value;
  };
  if (identifier && schema.type === "string") {
    for (const key of ["minLength", "maxLength"]) {
      if (key in schema) {
        next ??= { ...schema };
        delete next[key];
      }
    }
  }
  // An array of identifiers, or an identifier that may also be null: the same property.
  for (const key of ["anyOf", "oneOf", "allOf"]) {
    const variants = schema[key];
    if (!Array.isArray(variants)) continue;
    const compacted = variants.map((variant) => compact(variant, identifier));
    if (compacted.some((variant, index) => variant !== variants[index])) set(key, compacted);
  }
  if ("items" in schema) {
    const items = compact(schema.items, identifier);
    if (items !== schema.items) set("items", items);
  }
  if (isObject(schema.properties)) {
    const properties = schema.properties;
    let changed = false;
    const compacted: Record<string, unknown> = {};
    for (const [name, property] of Object.entries(properties)) {
      compacted[name] = compact(property, IDENTIFIER_PROPERTY.test(name));
      changed ||= compacted[name] !== property;
    }
    if (changed) set("properties", compacted);
  }
  return next ?? schema;
};

interface ToolDescriptor {
  readonly inputSchema: JsonSchema;
}

/** Descriptors are module constants, so each is compacted once for the process. */
const advertised = new WeakMap<ToolDescriptor, ToolDescriptor>();

export const advertisedToolDescriptor = <T extends ToolDescriptor>(descriptor: T): T => {
  const known = advertised.get(descriptor);
  if (known !== undefined) return known as T;
  const inputSchema = compact(descriptor.inputSchema, false) as JsonSchema;
  const result =
    inputSchema === descriptor.inputSchema ? descriptor : { ...descriptor, inputSchema };
  advertised.set(descriptor, result);
  return result;
};
