/**
 * JSON the host can read. JavaScript strings may hold half of a surrogate pair
 * (text cut by length does), which `JSON.stringify` escapes and Swift's decoder
 * turns the whole document down for. Each such half becomes U+FFFD.
 */
export function encodeJson(value: unknown): string {
  const json = JSON.stringify(value);
  // Whole pairs are written as they are, so an escaped surrogate is always half a pair.
  if (!json.includes("\\ud")) return json;
  return json.replace(/\\(?:u[0-9a-f]{4}|[^u])/gu, (escape) =>
    /^\\ud[89a-f]/u.test(escape) ? "\\ufffd" : escape,
  );
}

/** Whether text stops in the middle of a surrogate pair. */
export function endsInHalfPair(text: string): boolean {
  const last = text.charCodeAt(text.length - 1);
  return last >= 0xd800 && last <= 0xdbff;
}
