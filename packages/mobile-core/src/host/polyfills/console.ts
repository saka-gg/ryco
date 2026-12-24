import type { NativeHost } from "../native.ts";

function format(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) {
    const cause = value.cause === undefined ? "" : `\nCaused by: ${format(value.cause)}`;
    return `${value.name}: ${value.message}${value.stack ? `\n${value.stack}` : ""}${cause}`;
  }
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

export function createConsole(host: Pick<NativeHost, "log">) {
  const at =
    (level: Parameters<NativeHost["log"]>[0]) =>
    (...values: ReadonlyArray<unknown>) =>
      host.log(level, values.map(format).join(" "));
  const info = at("info");
  return {
    debug: at("debug"),
    trace: at("debug"),
    log: info,
    info,
    group: info,
    groupCollapsed: info,
    groupEnd: () => undefined,
    warn: at("warn"),
    error: at("error"),
  };
}
