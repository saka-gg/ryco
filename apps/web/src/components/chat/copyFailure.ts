import { errorMessage } from "~/lib/errorMessage";
import { stackedThreadToast, toastManager } from "../ui/toast";

/** A copy that failed says why; a clipboard the browser refused gets a hint. */
export function showCopyFailure(subject: string, error: unknown): void {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title: `Failed to copy ${subject}`,
      description:
        error instanceof DOMException && error.name === "NotAllowedError"
          ? "The browser blocked clipboard access. Allow it for this site and try again."
          : errorMessage(error, "An error occurred."),
    }),
  );
}
