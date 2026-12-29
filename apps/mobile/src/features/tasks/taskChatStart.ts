import { createTaskChatStart } from "@ryco/mobile-core/features/tasks/chatStart";
import { englishTaskTexts } from "@ryco/mobile-core/features/tasks/texts";

import { taskCache } from "./taskCache";
import { taskFileUploads } from "./taskFileUploads";
import { taskRuntime } from "./tasksRuntime";

/** Starting a task's chat over this app's connections (`createTaskChatStart`). */
export const { preflightTaskChatStart, delegateTaskChatStart } = createTaskChatStart({
  cache: taskCache,
  runtime: taskRuntime,
  files: taskFileUploads,
  texts: englishTaskTexts,
});
