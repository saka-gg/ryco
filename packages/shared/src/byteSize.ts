/**
 * A byte count in words ("1.5 KB", "12 GB"), the way every client states disk
 * and memory figures: binary units, one decimal below 10.
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value >= 10 || unitIndex === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIndex]}`;
}

/**
 * UTF-8 length of the payload without allocating a temporary byte buffer.
 *
 * Counted from UTF-16 code units without encoding: Hermes has no native
 * `TextEncoder`, and the polyfill allocates and walks a multi-megabyte buffer
 * just to read its length. Lone surrogates count as U+FFFD (3 bytes), exactly
 * as `TextEncoder` would encode them.
 */
export function utf8ByteLength(payload: string): number {
  let bytes = 0;
  for (let index = 0; index < payload.length; index += 1) {
    const unit = payload.charCodeAt(index);
    if (unit < 0x80) {
      bytes += 1;
    } else if (unit < 0x800) {
      bytes += 2;
    } else if (unit >= 0xd800 && unit <= 0xdbff && index + 1 < payload.length) {
      const next = payload.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}
