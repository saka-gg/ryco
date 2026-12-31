import { sourceTranslator } from "@ryco/client-runtime/i18n";
import { mobileFileEditorMessages } from "@ryco/client-runtime/i18n/messages/mobileFileEditor";
import { WORKSPACE_FILE_PREVIEW_MAX_BYTES } from "@ryco/client-runtime/state/files";
import type {
  ProjectReadFileResult,
  ProjectWriteFileFailureReason,
  ProjectWriteFileInput,
} from "@ryco/contracts";
import { utf8ByteLength } from "@ryco/shared/byteSize";

const english = sourceTranslator(mobileFileEditorMessages);

/**
 * Longest file the phone edits. A native multiline text field re-lays out the
 * whole document per keystroke, so past this a phone stutters; such files stay
 * read-only here and the desktop edits them.
 */
export const FILE_EDIT_MAX_CHARACTERS = 200_000;

function textProblem(contents: string, draft: boolean, t: typeof english) {
  if (contents.length > FILE_EDIT_MAX_CHARACTERS) return t(draft ? "draftTooLarge" : "tooLarge");
  if (contents.includes("\0")) return t(draft ? "invalidText" : "notText");
  // In Unicode mode valid pairs are a single code point outside this range.
  if (/[\uD800-\uDFFF]/u.test(contents)) return t("invalidText");
  return null;
}

/** Expo's original contents-only check. */
export function fileEditProblem(
  file: Pick<ProjectReadFileResult, "contents"> | null,
): string | null {
  return file ? textProblem(file.contents, false, english) : english("unread");
}

/**
 * What the editor was opened from: the text it started with and the version,
 * encoding and line ending of that read. A save is judged against this
 * version, never a later re-read's, so a change made on the machine after the
 * editor opened is reported as a conflict instead of being overwritten.
 */
export interface FileEditBase {
  readonly contents: string;
  readonly version: string;
  readonly encoding: ProjectReadFileResult["encoding"];
  readonly lineEnding: ProjectReadFileResult["lineEnding"];
}

export function fileEditBase(read: ProjectReadFileResult): FileEditBase {
  return {
    contents: read.contents,
    version: read.version,
    encoding: read.encoding,
    lineEnding: read.lineEnding,
  };
}

/** The write a save sends, guarded by the version the editor was opened from. */
export function fileWriteInput(input: {
  readonly cwd: string;
  readonly relativePath: string;
  readonly contents: string;
  readonly base: FileEditBase;
}): ProjectWriteFileInput {
  return {
    cwd: input.cwd,
    relativePath: input.relativePath,
    contents: input.contents,
    expectedVersion: input.base.version,
    encoding: input.base.encoding,
    lineEnding: input.base.lineEnding,
  };
}

/** The machine's copy changed since the editor opened (a later read has another version). */
export function fileChangedSinceOpened(
  base: Pick<FileEditBase, "version"> | null,
  latest: Pick<ProjectReadFileResult, "version"> | null,
): boolean {
  return base !== null && latest !== null && latest.version !== base.version;
}

export interface FileEditState {
  readonly dirty: boolean;
  readonly lineCount: number;
}

export function fileEditState(original: string, draft: string): FileEditState {
  // Pasted text may use CR or CRLF. A trailing break ends the last line.
  let lines = 1;
  for (let index = 0; index < draft.length - 1; index += 1) {
    if (draft[index] === "\n" || (draft[index] === "\r" && draft[index + 1] !== "\n")) lines += 1;
  }
  return { dirty: original !== draft, lineCount: lines };
}

/** Guarded writes restore the original encoding and line endings before checking the byte cap.
 * CR and LF take one byte each. A pasted CRLF is a single break even in a CRLF file. */
function withinByteLimit(contents: string, base: FileEditBase) {
  const bom = base.encoding === "utf8-bom" ? 3 : 0;
  // A UTF-16 unit costs at most three bytes, including when a newline expands to CRLF.
  if (contents.length * 3 + bom <= WORKSPACE_FILE_PREVIEW_MAX_BYTES) return true;
  const encodedLines =
    base.lineEnding === "crlf"
      ? contents.replace(/\r\n?|\n/gu, "\r\n")
      : contents.replaceAll("\r\n", "\n");
  return utf8ByteLength(encodedLines) + bom <= WORKSPACE_FILE_PREVIEW_MAX_BYTES;
}

function guardedProblem(contents: string, base: FileEditBase, draft: boolean, t: typeof english) {
  // expectedVersion is optional on the wire. Never fall back to an unguarded write.
  if (!base.version || base.version !== base.version.trim() || base.version.length > 128)
    return t("version");
  if (base.lineEnding === "mixed") return t("mixed");
  if (
    (base.encoding !== "utf8" && base.encoding !== "utf8-bom") ||
    (base.lineEnding !== "lf" && base.lineEnding !== "cr" && base.lineEnding !== "crlf")
  )
    return t("unsupported");
  const problem = textProblem(contents, draft, t);
  if (problem) return problem;
  return withinByteLimit(contents, base) ? null : t(draft ? "draftTooLarge" : "tooLarge");
}

export function editorProblem(file: ProjectReadFileResult | null, t = english): string | null {
  // An unchanged read carries an empty placeholder for the client-held text.
  if (!file || file.unchanged) return t("unread");
  return guardedProblem(file.contents, file, false, t);
}

export function draftProblem(draft: string, base: FileEditBase, t = english): string | null {
  return guardedProblem(draft, base, true, t);
}

/** Never send a server diagnostic or a local path through the bridge. */
export function editorFailure(
  error: unknown,
  t = english,
): { kind: ProjectWriteFileFailureReason; message: string } {
  const reason = error && typeof error === "object" && "reason" in error ? error.reason : null;
  const kind =
    reason === "conflict" || reason === "deleted" || reason === "unsupported" ? reason : "failed";
  return { kind, message: t(kind) };
}
