import type { EnvironmentId } from "@ryco/contracts";

import { readPrimaryEnvironmentDescriptor } from "../environments/primary";

/**
 * Whether `environmentId` is the Desktop app's own node: the one environment
 * whose paths are on this computer, so native dialogs and the file manager
 * act on its files. A remote, SSH or hosted environment's paths are on another
 * machine, and a browser has no native bridge at all.
 */
export function isDesktopLocalEnvironment(input: {
  readonly environmentId: EnvironmentId | null | undefined;
  readonly primaryEnvironmentId: EnvironmentId | null;
}): boolean {
  return (
    input.environmentId !== null &&
    input.environmentId !== undefined &&
    input.primaryEnvironmentId !== null &&
    input.environmentId === input.primaryEnvironmentId &&
    typeof window !== "undefined" &&
    window.desktopBridge !== undefined
  );
}

const FILE_EXTENSION_PATTERN = /^.+\.[A-Za-z0-9_-]+$/;

/**
 * Whether a referenced path may name a folder: it ends in a separator, or its
 * last segment has no file extension (`src/components`, `.github`). A name
 * with an extension (`app.ts`) is taken for a file without asking the disk,
 * so ordinary file links never wait on a lookup.
 */
export function mayNameFolder(path: string): boolean {
  if (/[\\/]$/.test(path)) return true;
  const basename = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  return basename.length > 0 && !FILE_EXTENSION_PATTERN.test(basename);
}

/**
 * Whether a click on a reference to `path` (no line: a line names a file)
 * should first try it as a folder in the file manager. Read at click time, so
 * links never subscribe to the primary environment.
 */
export function shouldTryFolderInFileManager(input: {
  readonly environmentId: EnvironmentId | null | undefined;
  readonly path: string;
  readonly line: number | undefined;
}): boolean {
  return (
    input.line === undefined &&
    mayNameFolder(input.path) &&
    isDesktopLocalEnvironment({
      environmentId: input.environmentId,
      primaryEnvironmentId: readPrimaryEnvironmentDescriptor()?.environmentId ?? null,
    }) &&
    window.desktopBridge?.openFolder !== undefined
  );
}

/**
 * Opens `path` in Finder, Explorer or the desktop's file manager when it is a
 * folder on this computer. False when it is not one (or the Desktop app cannot
 * tell), so the caller opens it as a file instead.
 */
export async function openFolderInFileManager(path: string): Promise<boolean> {
  const openFolder = typeof window === "undefined" ? undefined : window.desktopBridge?.openFolder;
  if (!openFolder) return false;
  return openFolder(path).catch(() => false);
}
