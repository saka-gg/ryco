import { watchProjectFile } from "@ryco/client-runtime/rpc/projectFileWatch";
import { normalizeWorkspaceRelativePath } from "@ryco/client-runtime/state/files";
import type { ProjectFileChangeEvent } from "@ryco/contracts";

import type { FilesPlace } from "../files/places.ts";

/**
 * The editor supplies the live place for projectsSubscribeFileChanges and releases it
 * when that permission or checkout changes. Share the viewer's stream, including its
 * first version. Only the editor can compare a notice with the version it opened.
 */
export function watchEditorFile(
  place: FilesPlace,
  path: string,
  changed: (event: ProjectFileChangeEvent) => void,
): () => void {
  const subscribe = place.api?.projects.subscribeFileChanges;
  if (
    !place.watchesFiles ||
    !subscribe ||
    path.includes("\0") ||
    path.trim() !== path ||
    normalizeWorkspaceRelativePath(path) !== path
  )
    return () => {};

  // A listener earlier in the shared stream's dispatch may have closed this editor.
  let active = true;
  const stop = watchProjectFile(subscribe, { cwd: place.cwd, relativePath: path }, (event) => {
    if (active) changed(event);
  });
  return () => {
    if (!active) return;
    active = false;
    stop();
  };
}
