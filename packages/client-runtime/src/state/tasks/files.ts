import { LOCAL_TASK_MAX_FILE_TOTAL_BYTES, LOCAL_TASK_MAX_FILES } from "@ryco/contracts/local-tasks";
import {
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@ryco/contracts/orchestration";
import { RELAY_MAX_RPC_MESSAGE_BYTES } from "@ryco/contracts/relay-constants";

/**
 * The pure half of adding files to a task, on every client: which files it
 * can take, under what names, and how large a file can be on each
 * connection. Each client does the reads and uploads.
 */

/** What the rules read of a picked file: a DOM `File` fits, and so does a phone's pick. */
export interface TaskFileSource {
  readonly name: string;
  /** The MIME type, possibly with parameters. */
  readonly type: string;
  readonly size: number;
}

/** Room in an inline add's message for everything but the file: the RPC envelope, the name, the E2EE framing. */
const INLINE_MESSAGE_RESERVE_BYTES = 64 * 1024;

/**
 * The largest file that can go inline: as a data URL inside one
 * `addLocalTaskFile` call, which the hosted relay refuses once the message is
 * over `RELAY_MAX_RPC_MESSAGE_BYTES`. Base64 takes four bytes for every three.
 */
export const TASK_FILE_INLINE_MAX_BYTES = Math.floor(
  ((RELAY_MAX_RPC_MESSAGE_BYTES - INLINE_MESSAGE_RESERVE_BYTES) * 3) / 4,
);

const MIME_TYPE_PATTERN = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;
const FALLBACK_MIME_TYPE = "application/octet-stream";

/** A name the node stores as is: no path separators or control characters, at most 255 characters. */
export function sanitizeTaskFileName(name: string, type: "image" | "file"): string {
  const cleaned = name
    .replace(/[/\\\p{Cc}]+/gu, "_")
    .trim()
    .slice(0, 255)
    .trim();
  return cleaned.length > 0 ? cleaned : type;
}

function taskFileMimeType(file: Pick<TaskFileSource, "type">): string {
  const mimeType = file.type.split(";", 1)[0]!.trim();
  return mimeType.length <= 100 && MIME_TYPE_PATTERN.test(mimeType) ? mimeType : FALLBACK_MIME_TYPE;
}

const megabytes = (bytes: number) => Math.round(bytes / (1024 * 1024));

export interface TaskFileCandidate<F extends TaskFileSource = TaskFileSource> {
  readonly file: F;
  readonly name: string;
  readonly mimeType: string;
  readonly type: "image" | "file";
}

/** Why a file was refused, for an app with its own words; sizes in MB. */
export type TaskFileProblem =
  | {
      readonly kind: "tooLargeForConnection" | "size";
      readonly name: string;
      readonly megabytes: number;
    }
  | { readonly kind: "count"; readonly count: number }
  | { readonly kind: "total"; readonly megabytes: number };

function taskFileProblemText(problem: TaskFileProblem): string {
  switch (problem.kind) {
    case "tooLargeForConnection":
      return `'${problem.name}' is larger than ${problem.megabytes}MB, the most this connection can send.`;
    case "size":
      return `'${problem.name}' must be non-empty and no larger than ${problem.megabytes}MB.`;
    case "count":
      return `A task holds up to ${problem.count} files.`;
    case "total":
      return `A task’s files can total at most ${problem.megabytes}MB.`;
  }
}

/**
 * The files a task can take, in order, and why any were refused: an image
 * or file over a message's size limit (or over what fits one message when it
 * goes inline), more files than a message carries, or more bytes than it
 * holds altogether (counting what the task holds and what is on its way).
 */
export function planTaskFileAdds<F extends TaskFileSource>(input: {
  readonly files: ReadonlyArray<F>;
  readonly heldCount: number;
  readonly heldBytes: number;
  /** The node's streaming limit for files, when uploads stream. */
  readonly streamingMaxBytes: number | null;
  /** The most one file can be when it goes inline (`TASK_FILE_INLINE_MAX_BYTES`), when it does. */
  readonly inlineMaxBytes: number | null;
}): {
  readonly accepted: ReadonlyArray<TaskFileCandidate<F>>;
  readonly problem: TaskFileProblem | null;
  /** The problem in English. */
  readonly error: string | null;
} {
  const accepted: TaskFileCandidate<F>[] = [];
  let count = input.heldCount;
  let bytes = input.heldBytes;
  let problem: TaskFileProblem | null = null;
  for (const file of input.files) {
    const type = file.type.startsWith("image/") ? "image" : "file";
    const name = sanitizeTaskFileName(file.name, type);
    const messageLimit =
      type === "image"
        ? PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
        : Math.min(
            input.streamingMaxBytes ?? PROVIDER_SEND_TURN_MAX_FILE_BYTES,
            PROVIDER_SEND_TURN_MAX_FILE_BYTES,
          );
    const limit = Math.min(messageLimit, input.inlineMaxBytes ?? messageLimit);
    if (file.size <= 0 || file.size > limit) {
      problem = {
        kind: file.size > 0 && limit < messageLimit ? "tooLargeForConnection" : "size",
        name,
        megabytes: megabytes(limit),
      };
      continue;
    }
    if (count >= LOCAL_TASK_MAX_FILES) {
      problem = { kind: "count", count: LOCAL_TASK_MAX_FILES };
      break;
    }
    if (bytes + file.size > LOCAL_TASK_MAX_FILE_TOTAL_BYTES) {
      problem = { kind: "total", megabytes: megabytes(LOCAL_TASK_MAX_FILE_TOTAL_BYTES) };
      continue;
    }
    accepted.push({ file, name, mimeType: taskFileMimeType(file), type });
    count += 1;
    bytes += file.size;
  }
  return { accepted, problem, error: problem === null ? null : taskFileProblemText(problem) };
}
