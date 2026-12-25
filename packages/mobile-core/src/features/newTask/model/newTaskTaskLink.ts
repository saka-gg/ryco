import type { EnvironmentId, ProjectId } from "@ryco/contracts";

/** The task a New Task draft starts a chat for, as the draft keeps it. */
export interface NewTaskTaskLink {
  readonly environmentId: EnvironmentId;
  readonly taskId: string;
  readonly title: string;
  /** The task's project; null when the chat's project becomes the task's. */
  readonly projectId: ProjectId | null;
}

/**
 * Whether moving the draft keeps it the task's chat: the task lives on its
 * machine, and a task with a project starts its chats only there.
 */
export function keepsTaskLink(
  link: NewTaskTaskLink,
  target: { readonly environmentId: EnvironmentId | null; readonly projectId: ProjectId | null },
): boolean {
  return (
    target.environmentId === link.environmentId &&
    (link.projectId === null || target.projectId === link.projectId)
  );
}
