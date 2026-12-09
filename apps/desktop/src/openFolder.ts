import * as FS from "node:fs/promises";
import * as Path from "node:path";

export interface OpenFolderDeps {
  /** Whether `path` is a directory; rejects when it does not exist. */
  readonly isDirectory: (path: string) => Promise<boolean>;
  /** Electron's `shell.openPath`: resolves an error message, empty on success. */
  readonly openPath: (path: string) => Promise<string>;
}

const defaultDeps: Pick<OpenFolderDeps, "isDirectory"> = {
  isDirectory: async (path) => (await FS.stat(path)).isDirectory(),
};

/**
 * Opens `rawPath` in the system file manager (Finder, Explorer, the desktop's
 * file manager) when it is an absolute path to a folder on this computer.
 * Anything else opens nothing and resolves false, so the renderer can fall
 * back to opening it as a file: a file is never launched from here.
 */
export async function openFolderInFileManager(
  rawPath: unknown,
  deps: Pick<OpenFolderDeps, "openPath"> & Partial<OpenFolderDeps>,
): Promise<boolean> {
  if (typeof rawPath !== "string" || rawPath.length === 0 || rawPath.includes("\0")) return false;
  if (!Path.isAbsolute(rawPath)) return false;
  const path = Path.normalize(rawPath);
  const isDirectory = deps.isDirectory ?? defaultDeps.isDirectory;
  try {
    if (!(await isDirectory(path))) return false;
    return (await deps.openPath(path)) === "";
  } catch {
    return false;
  }
}
