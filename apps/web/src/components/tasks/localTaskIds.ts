let taskIdSequence = 0;

/**
 * A new task's id. Ids sort in creation order, so tasks added together
 * (a pasted list) keep their order when their creation times tie.
 */
export function newLocalTaskId(): string {
  taskIdSequence = (taskIdSequence + 1) % 36 ** 4;
  const time = Date.now().toString(36).padStart(9, "0");
  const sequence = taskIdSequence.toString(36).padStart(4, "0");
  const random = Math.floor(Math.random() * 36 ** 6)
    .toString(36)
    .padStart(6, "0");
  return `task-${time}${sequence}${random}`;
}
