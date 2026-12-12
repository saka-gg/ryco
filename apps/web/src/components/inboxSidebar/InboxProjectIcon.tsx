import { FolderIcon, MessageCircleIcon } from "lucide-react";

import { ProjectFavicon } from "../ProjectFavicon";
import type { InboxSidebarRow } from "./inboxSidebarModel";

export function InboxProjectIcon(props: {
  readonly row: InboxSidebarRow;
  readonly className?: string;
}) {
  const project = props.row.project;
  if (props.row.isChat) {
    return (
      <MessageCircleIcon
        aria-hidden
        className={`${props.className ?? "size-3.5"} shrink-0 opacity-60`}
      />
    );
  }
  if (!project) {
    return (
      <FolderIcon aria-hidden className={`${props.className ?? "size-3.5"} shrink-0 opacity-60`} />
    );
  }
  return (
    <ProjectFavicon
      key={`${props.row.environmentId}:${project.id}:${project.customAvatarContentHash ?? ""}`}
      environmentId={props.row.environmentId}
      cwd={project.cwd}
      projectId={project.id}
      customAvatarContentHash={project.customAvatarContentHash ?? null}
      className={`${props.className ?? "size-3.5"} shrink-0`}
    />
  );
}
