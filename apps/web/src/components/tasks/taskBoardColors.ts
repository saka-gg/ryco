import type { BoardColumn } from "./taskBoard.logic";
import type { colors } from "../projects/board/kanbanColors";

export const TASK_COLUMN_COLORS = {
  todo: "slate",
  attention: "amber",
  running: "blue",
  review: "violet",
  done: "emerald",
} as const satisfies Record<BoardColumn, keyof typeof colors>;
