/**
 * Pi's RPC framing: one JSON object per LF-terminated record, an optional CR before the LF.
 * Records are split on LF only; U+2028 and U+2029 are valid inside JSON strings, which is why
 * Node's `readline` must not be used here (Pi's RPC docs say the same).
 *
 * @module piJsonl
 */

/**
 * Longest record kept. Pi's largest records are `message_end` and `agent_end` with tool output
 * and images; anything past this is dropped (and reported) instead of growing the buffer
 * without bound.
 */
export const PI_MAX_RECORD_CHARS = 64 * 1024 * 1024;

export interface PiJsonlChunk {
  readonly lines: ReadonlyArray<string>;
  /** Lengths of records dropped for exceeding the limit. */
  readonly droppedLengths: ReadonlyArray<number>;
}

/** A stateful splitter: feed decoded text, get the complete lines. `flush` ends the stream. */
export function makePiJsonlFramer(maxRecordChars: number = PI_MAX_RECORD_CHARS) {
  let buffer = "";
  let dropping = false;
  let droppedLength = 0;

  const push = (chunk: string): PiJsonlChunk => {
    const lines: string[] = [];
    const droppedLengths: number[] = [];
    let start = 0;
    while (start <= chunk.length) {
      const newline = chunk.indexOf("\n", start);
      const end = newline < 0 ? chunk.length : newline;
      const piece = chunk.slice(start, end);
      if (dropping) {
        droppedLength += piece.length;
      } else if (buffer.length + piece.length > maxRecordChars) {
        droppedLength = buffer.length + piece.length;
        buffer = "";
        dropping = true;
      } else {
        buffer += piece;
      }
      if (newline < 0) break;
      if (dropping) {
        droppedLengths.push(droppedLength);
      } else {
        const line = buffer.endsWith("\r") ? buffer.slice(0, -1) : buffer;
        if (line.trim().length > 0) lines.push(line);
      }
      buffer = "";
      dropping = false;
      droppedLength = 0;
      start = newline + 1;
    }
    return { lines, droppedLengths };
  };

  return {
    push,
    /** The unterminated rest of the stream, as Pi may end it without a final LF. */
    flush: (): PiJsonlChunk => push("\n"),
  };
}

export type PiRecord = Readonly<Record<string, unknown>>;

/** A record, or undefined for a line that is not a JSON object (Pi keeps stdout for records). */
export function parsePiRecord(line: string): PiRecord | undefined {
  try {
    const parsed: unknown = JSON.parse(line);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as PiRecord)
      : undefined;
  } catch {
    return undefined;
  }
}

/** One command or response line, LF-terminated. */
export function encodePiRecord(record: PiRecord): string {
  return `${JSON.stringify(record)}\n`;
}
