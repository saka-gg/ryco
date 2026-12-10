import type { tasksMessages } from "@ryco/client-runtime/i18n/messages/tasks";
import { taskLinkLabelIn, type TaskThreadLinkTarget } from "@ryco/client-runtime/state/tasks";

import type { Translator } from "~/i18n";

type TasksTranslator = Translator<typeof tasksMessages.source>;
type TaskLink = Parameters<typeof taskLinkLabelIn>[0];

/** The machine a chat moved to, or "another machine" when the link does not name it. */
function machineName(t: TasksTranslator, machineLabel: string | undefined): string {
  return machineLabel ?? t("links.elsewhere.anotherMachine");
}

/**
 * The words a task's link shows as, in the language showing: a chat that moved to another machine
 * reads "Chat on <machine>" (docs/thread-forks.md); every other link as `taskLinkLabelIn` says.
 */
export function taskLinkText(
  t: TasksTranslator,
  link: TaskLink,
  chats: Parameters<typeof taskLinkLabelIn>[1],
): string {
  if (link.kind === "thread" && link.environmentId !== undefined) {
    return t("links.elsewhere.chatOn", { machine: machineName(t, link.machineLabel) });
  }
  return taskLinkLabelIn(link, chats);
}

/** What a chat link to another machine says on hover: open it there, or where it lives. */
export function taskElsewhereText(
  t: TasksTranslator,
  link: TaskLink,
  target: Extract<TaskThreadLinkTarget, { readonly kind: "elsewhere" }>,
): string {
  const machine = machineName(t, link.kind === "thread" ? link.machineLabel : undefined);
  return target.connected
    ? t("links.elsewhere.open", { machine })
    : t("links.elsewhere.offline", { machine });
}
