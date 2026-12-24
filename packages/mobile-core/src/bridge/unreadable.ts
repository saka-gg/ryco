import * as Schema from "effect/Schema";

import type { WireSchema } from "./define.ts";

type Issue = Schema.SchemaError["issue"];
type Composite = Extract<Issue, { readonly _tag: "Composite" }>;

/** Enough to find the field; a list of a thousand wrong rows says no more. */
const MAX_PROBLEMS = 5;

/** A field the schema names, or an index. The keys of a record are part of the value: `*`. */
function segmentOf(key: PropertyKey, parent: Composite["ast"] | null): string {
  if (typeof key === "number") return String(key);
  const named =
    parent?._tag === "Objects" && parent.propertySignatures.some(({ name }) => name === key);
  return named ? String(key) : "*";
}

/** What an issue says about the shape. Never its `input` or a message, which quote the value. */
function problems(
  issue: Issue,
  path: string,
  parent: Composite["ast"] | null = null,
): ReadonlyArray<string> {
  switch (issue._tag) {
    case "Pointer": {
      const [first, ...deeper] = issue.path;
      const segments = first === undefined ? [] : [segmentOf(first, parent)];
      // A pointer of several steps passes no schema on the way that could name them.
      segments.push(...deeper.map((key) => segmentOf(key, null)));
      return problems(issue.issue, [path, ...segments].filter((part) => part !== "").join("."));
    }
    case "Composite":
      return issue.issues.flatMap((child) => problems(child, path, issue.ast));
    case "Encoding":
      return problems(issue.issue, path);
    case "InvalidType":
      return [`${path || "the value"}: not a ${issue.ast._tag}`];
    default:
      return [`${path || "the value"}: ${issue._tag}`];
  }
}

/**
 * Where a value does not have the shape its schema asks for, for the log. It names fields and
 * kinds and nothing the value holds: a payload can be a message, a pairing link or a code.
 */
export function describeUnreadable(error: unknown): string {
  if (!Schema.isSchemaError(error)) return "unreadable";
  const found = problems(error.issue, "");
  const rest = found.length - MAX_PROBLEMS;
  return `${found.slice(0, MAX_PROBLEMS).join("; ")}${rest > 0 ? `; ${rest} more` : ""}`;
}

/** An error as it may be logged: one of a schema is replaced, because its message quotes the value. */
export function loggableError(error: unknown): unknown {
  return Schema.isSchemaError(error) ? new Error(describeUnreadable(error)) : error;
}

/** Decodes what came over the bridge. A failure names `what` and the fields, never a value. */
export function wireDecoder<S extends WireSchema>(
  schema: S,
  what: string,
): (value: unknown) => S["Type"] {
  const decode = Schema.decodeUnknownSync(schema);
  return (value) => {
    try {
      return decode(value);
    } catch (error) {
      // oxlint-disable-next-line eslint/preserve-caught-error -- The cause quotes the value, and whoever logs an error logs its cause.
      throw new Error(`${what} could not be read (${describeUnreadable(error)}).`);
    }
  };
}
