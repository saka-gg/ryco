import { editorFailure } from "@ryco/mobile-core/features/fileEditor/model";

export {
  FILE_EDIT_MAX_CHARACTERS,
  fileChangedSinceOpened,
  fileEditBase,
  fileEditProblem,
  fileEditState,
  fileWriteInput,
  type FileEditBase,
  type FileEditState,
} from "@ryco/mobile-core/features/fileEditor/model";
export { previewRuns, type PreviewRun } from "@ryco/mobile-core/features/fileSearch/model";

/** Keep Expo's fallback to the original error here, outside the native bridge. */
export function fileSaveFailureMessage(error: unknown): string {
  const failure = editorFailure(error);
  return failure.kind === "failed" && error instanceof Error && error.message.trim().length > 0
    ? error.message
    : failure.message;
}
