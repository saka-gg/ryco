import { createCell } from "../../bridge/source.ts";
import {
  appendFatalErrorRecord,
  parseFatalErrorRecords,
  type FatalErrorRecord,
} from "../../diagnostics/fatalErrorRecorder.ts";
import { withoutPrivateText } from "../../diagnostics/privateText.ts";
import type { CorePlatform } from "../../runtime.ts";

export interface Crash {
  readonly at: string;
  readonly message: string;
  readonly stack: string | null;
}

/** The crashes this phone keeps, redacted before they are written. */
export function createCrashLog(file: CorePlatform["crashLog"]) {
  /** Null until the file was read. */
  const records = createCell<ReadonlyArray<FatalErrorRecord> | null>(null);
  /** Reads and writes run one after the other: two crashes at once must both be kept. */
  let last: Promise<unknown> = Promise.resolve();
  const next = <Result>(work: () => Promise<Result>): Promise<Result> => {
    const result = last.then(work);
    last = result.catch(() => undefined);
    return result;
  };
  const show = (text: string | null) => records.write(parseFatalErrorRecords(text, Date.now()));

  return {
    read: records.read,
    subscribe: records.subscribe,
    load: () =>
      next(async () => {
        // A file that cannot be read lists nothing: this screen has no better answer.
        show(await file.read().catch(() => null));
      }),
    record: ({ at, message, stack }: Crash) =>
      next(async () => {
        const error = new Error(withoutPrivateText(message));
        error.name = "Crash";
        error.stack = stack === null ? "" : withoutPrivateText(stack);
        const time = Date.parse(at);
        const text = appendFatalErrorRecord(
          await file.read().catch(() => null),
          error,
          Number.isFinite(time) ? time : Date.now(),
        );
        await file.write(text);
        if (records.read() !== null) show(text);
      }),
    clear: () =>
      next(async () => {
        await file.write(null);
        show(null);
      }),
  };
}

export type CrashLog = ReturnType<typeof createCrashLog>;
