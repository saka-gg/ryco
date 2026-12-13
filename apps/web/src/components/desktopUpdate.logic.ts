import type { DesktopUpdateActionResult, DesktopUpdateState } from "@ryco/contracts";

export type DesktopUpdateButtonAction = "download" | "install" | "none";

export function resolveDesktopUpdateButtonAction(
  state: DesktopUpdateState,
): DesktopUpdateButtonAction {
  if (state.downloadedVersion) {
    return "install";
  }
  if (state.status === "available") {
    return "download";
  }
  if (state.status === "error") {
    if (state.errorContext === "download" && state.availableVersion) {
      return "download";
    }
  }
  return "none";
}

export function isDesktopUpdateButtonDisabled(state: DesktopUpdateState | null): boolean {
  return state?.status === "downloading";
}

/**
 * What went wrong with the last download or install, with the updater's own reason. A failed
 * download leaves the state at "available", so the status alone does not show it: a background
 * download would otherwise fail without a trace.
 */
export function getDesktopUpdateFailure(state: DesktopUpdateState): string | null {
  if (state.status !== "available" && state.status !== "error") return null;
  const reason = state.message?.trim();
  const because = reason ? `: ${reason}` : ".";
  if (state.errorContext === "download" && state.availableVersion) {
    return `Download of ${state.availableVersion} failed${because}`;
  }
  if (state.errorContext === "install" && state.downloadedVersion) {
    return `Install of ${state.downloadedVersion} failed${because}`;
  }
  return null;
}

export function getDesktopUpdateButtonTooltip(state: DesktopUpdateState): string {
  const failure = getDesktopUpdateFailure(state);
  if (failure) return `${failure} Click to retry.`;
  if (state.status === "available") {
    return `Update ${state.availableVersion ?? "available"} ready to download`;
  }
  if (state.status === "downloading") {
    const progress =
      typeof state.downloadPercent === "number" ? ` (${Math.floor(state.downloadPercent)}%)` : "";
    return `Downloading update${progress}`;
  }
  if (state.status === "downloaded") {
    return `Update ${state.downloadedVersion ?? state.availableVersion ?? "ready"} downloaded. Click to restart and install.`;
  }
  if (state.status === "error") {
    return state.message ?? "Update failed";
  }
  return "Up to date";
}

export function getDesktopUpdateInstallConfirmationMessage(
  state: Pick<DesktopUpdateState, "availableVersion" | "downloadedVersion">,
): string {
  const version = state.downloadedVersion ?? state.availableVersion;
  return `Install update${version ? ` ${version}` : ""} and restart Ryco?\n\nAny running tasks will be interrupted. Make sure you're ready before continuing.`;
}

export function getDesktopUpdateActionError(result: DesktopUpdateActionResult): string | null {
  if (!result.accepted || result.completed) return null;
  if (typeof result.state.message !== "string") return null;
  const message = result.state.message.trim();
  return message.length > 0 ? message : null;
}

export function shouldToastDesktopUpdateActionResult(result: DesktopUpdateActionResult): boolean {
  return getDesktopUpdateActionError(result) !== null;
}

export function canCheckForUpdate(state: DesktopUpdateState | null): boolean {
  if (!state || !state.enabled) return false;
  return (
    state.status !== "checking" &&
    state.status !== "downloading" &&
    state.status !== "downloaded" &&
    state.status !== "disabled"
  );
}
