import { tasksMessages } from "@ryco/client-runtime/i18n/messages/tasks";
import type { TaskSaveResult } from "@ryco/client-runtime/state/tasks";
import {
  LOCAL_TASK_TITLE_MAX_LENGTH,
  LOCAL_TASK_ASSIGNEE_MAX_LENGTH,
  LOCAL_TASK_NOTES_MAX_LENGTH,
  type LocalTask,
  type LocalTaskUpdateInput,
} from "@ryco/contracts";
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "~/i18n";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { TaskDuePopover } from "./TaskDuePopover";
import type { BoardCard } from "./taskBoard.logic";
import { saveBoardCard } from "./useTaskBoard";

const FIELD = "block w-full rounded-md border border-border bg-background px-2 py-1.5 mt-1 text-sm";
const PRIORITIES = ["low", "normal", "high", "urgent"] as const;
type Priority = LocalTask["priority"];
type Fields = Omit<LocalTaskUpdateInput, "taskId" | "expectedRevision">;
type Outcome = TaskSaveResult | "unchanged";

export function editableCard(card: BoardCard): boolean {
  return (
    !!card.machine.writable && card.coverage === "live" && !card.task.creating && !card.task.saving
  );
}

function Assignee({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const t = useTranslation(tasksMessages);
  return (
    <label className="block">
      {t("board.assignee")}
      <input
        className={FIELD}
        value={value}
        // Pasted names can include tabs and other control characters that the
        // task contract rejects. Show the same label that both editors save.
        onChange={(event) => onChange(event.target.value.replace(/\p{Cc}+/gu, " "))}
        placeholder={t("board.unassigned")}
        maxLength={LOCAL_TASK_ASSIGNEE_MAX_LENGTH}
      />
      <span className="text-xs text-muted-foreground">{t("board.labelOnly")}</span>
    </label>
  );
}

function PrioritySelect({
  value,
  onChange,
}: {
  value: Priority;
  onChange: (value: Priority) => void;
}) {
  const t = useTranslation(tasksMessages);
  return (
    <label className="block">
      {t("board.priority")}
      <select
        className={FIELD}
        value={value}
        onChange={(event) => onChange(event.target.value as Priority)}
      >
        {PRIORITIES.map((priority) => (
          <option key={priority} value={priority}>
            {t(`board.${priority}`)}
          </option>
        ))}
      </select>
    </label>
  );
}

/** A selection carries only the task and revision the user saw, never its
 * text, private chat summaries or the live connection to the machine. */
export function pinBoardCard({ key, machine, task }: BoardCard) {
  return {
    key,
    machine: { environmentId: machine.environmentId, session: machine.session ?? null },
    taskId: task.taskId,
    revision: task.revision,
  };
}
type BoardPin = ReturnType<typeof pinBoardCard>;

async function submit(card: BoardPin, fields: Fields): Promise<TaskSaveResult> {
  try {
    return await saveBoardCard(card.machine, {
      taskId: card.taskId,
      expectedRevision: card.revision,
      ...fields,
    });
  } catch {
    return "unconfirmed";
  }
}

/** Hold the version the user opened even as new snapshots come in. */
export function BoardCardEditor({ card, onClose }: { card: BoardCard; onClose: () => void }) {
  const t = useTranslation(tasksMessages);
  const [original] = useState(() => pinBoardCard(card));
  const [openedAt] = useState(Date.now);
  const [task] = useState(() => {
    const { taskId, title, notes, priority, dueAt, state, assignee } = card.task;
    return {
      taskId,
      title,
      notes,
      priority,
      dueAt,
      state,
      assignee,
      supportsAssignees: card.machine.assignees,
    };
  });
  const [title, setTitle] = useState(task.title);
  const [notes, setNotes] = useState(task.notes);
  const [priority, setPriority] = useState(task.priority);
  const [dueAt, setDueAt] = useState(task.dueAt);
  const [done, setDone] = useState(task.state === "done");
  const [assignee, setAssignee] = useState(task.assignee ?? "");
  const [error, setError] = useState<TaskSaveResult | null>(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const changed = card.task.revision !== original.revision;
  const unavailable = !editableCard(card) || card.machine.session !== original.machine.session;
  const issue = unavailable ? "unavailable" : changed ? "changed" : error;
  const dirty =
    title.trim() !== task.title ||
    notes !== task.notes ||
    priority !== task.priority ||
    dueAt !== task.dueAt ||
    done !== (task.state === "done") ||
    assignee.trim() !== (task.assignee ?? "");

  async function save() {
    if (inFlight.current || error !== null || !dirty || changed || unavailable || !title.trim())
      return;
    inFlight.current = true;
    setSaving(true);
    const outcome = await submit(original, {
      title: title.trim(),
      notes,
      priority,
      dueAt,
      state: done ? "done" : "todo",
      ...(task.supportsAssignees && assignee.trim() !== (task.assignee ?? "")
        ? { assignee: assignee.trim() || null }
        : {}),
    });
    if (outcome === "saved") onClose();
    else setError(outcome);
    setSaving(false);
    inFlight.current = false;
  }
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <fieldset className="space-y-3" disabled={saving}>
        <label className="block">
          {t("row.titleLabel")}
          <input
            required
            className={FIELD}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={LOCAL_TASK_TITLE_MAX_LENGTH}
          />
        </label>
        <label className="block">
          {t("notes.label")}
          <textarea
            rows={4}
            className={FIELD}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            maxLength={LOCAL_TASK_NOTES_MAX_LENGTH}
          />
        </label>
        {task.supportsAssignees ? <Assignee value={assignee} onChange={setAssignee} /> : null}
        <PrioritySelect value={priority} onChange={setPriority} />
        <div className="flex items-center justify-between gap-2">
          <TaskDuePopover
            taskId={task.taskId}
            dueAt={dueAt}
            now={openedAt}
            onDueChange={(_, date) => setDueAt(date)}
          />
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={done}
              onChange={(event) => setDone(event.target.checked)}
            />
            {t("board.done")}
          </label>
        </div>
      </fieldset>
      {issue && !saving ? (
        <p role="alert" className="text-warning">
          {t(`board.${issue}`)}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={onClose}>
          {t("board.cancel")}
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={saving || !dirty || !title.trim() || changed || unavailable || error !== null}
        >
          {t(saving ? "board.saving" : "board.save")}
        </Button>
      </div>
    </form>
  );
}

type Operation = "markDone" | "reopen" | "priority" | "assign";
export type BoardSelection = ReadonlyMap<string, BoardPin>;
export const SELECTION_LIMIT = 50;

function changeFor(
  action: Operation,
  task: LocalTask,
  priority: Priority,
  assignee: string,
): Fields | null {
  switch (action) {
    case "markDone":
      return task.state === "done" ? null : { state: "done" };
    case "reopen":
      return task.state === "todo" ? null : { state: "todo" };
    case "priority":
      return task.priority === priority ? null : { priority };
    case "assign":
      return (task.assignee ?? "") === assignee ? null : { assignee: assignee || null };
  }
}

/** No reconnects or background queue. Each click confirms exactly the rows
 * shown here. Each save rechecks ownership, session and revision individually. */
export function BoardBatchEditor({
  selection,
  cards,
  onClose,
}: {
  selection: BoardSelection;
  cards: readonly BoardCard[];
  onClose: () => void;
}) {
  const t = useTranslation(tasksMessages);
  const [action, setAction] = useState<Operation>("markDone");
  const [priority, setPriority] = useState<Priority>("normal");
  const [assignee, setAssignee] = useState("");
  const [results, setResults] = useState<ReadonlyMap<string, Outcome>>(new Map());
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const active = useRef<BoardSelection | null>(null);
  useLayoutEffect(() => {
    active.current = selection;
    return () => {
      active.current = null;
    };
  }, [selection]);
  const selected = cards.filter((card) => selection.has(card.key));
  const allowAssignment = selected.every((card) => card.machine.assignees);
  const rows = selected.map((card) => {
    const original = selection.get(card.key)!;
    const fields = changeFor(action, card.task, priority, assignee.trim());
    const reason: Outcome | undefined =
      results.get(card.key) ??
      (!editableCard(card) || card.machine.session !== original.machine.session
        ? "unavailable"
        : card.task.revision !== original.revision
          ? "changed"
          : fields === null
            ? "unchanged"
            : undefined);
    return { card, original, fields, reason };
  });
  const ready =
    rows.some((row) => row.reason === undefined) &&
    (action !== "assign" || allowAssignment) &&
    !saving &&
    results.size === 0;
  async function apply() {
    if (!ready || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    // Keep requests serial to bound load and check each target at send time.
    for (const { original, fields, reason } of rows) {
      // A request can finish after navigation or revocation. Never start
      // a removed row, even if a task with its key has since reappeared.
      if (!active.current) break;
      if (active.current.get(original.key) !== original) continue;
      // An unchanged card needs no request. Keep deriving its status from
      // live data in case another client edits it while the batch is running.
      if (!fields) continue;
      const outcome = reason ?? (await submit(original, fields));
      setResults((previous) => new Map(previous).set(original.key, outcome));
    }
    setSaving(false);
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{t("board.bulk")}</DialogTitle>
          <DialogDescription>{t("board.summary")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-4 text-sm">
          <fieldset className="space-y-2" disabled={saving || results.size > 0}>
            <label className="block">
              {t("board.action")}
              <select
                value={action}
                className={FIELD}
                onChange={(event) => setAction(event.target.value as Operation)}
              >
                <option value="markDone">{t("board.markDone")}</option>
                <option value="reopen">{t("board.reopen")}</option>
                <option value="priority">{t("board.priority")}</option>
                {allowAssignment || action === "assign" ? (
                  <option value="assign">{t("board.assign")}</option>
                ) : null}
              </select>
            </label>
            {action === "priority" ? (
              <PrioritySelect value={priority} onChange={setPriority} />
            ) : null}
            {action === "assign" ? <Assignee value={assignee} onChange={setAssignee} /> : null}
          </fieldset>
          <ul aria-live="polite" className="max-h-64 overflow-auto divide-y">
            {rows.map(({ card, reason }) => (
              <li key={card.key} className="py-2 wrap-anywhere">
                <span className="font-medium">{card.machine.label}</span> · {card.task.title}
                {reason ? (
                  <p
                    className={
                      reason === "saved"
                        ? "text-success"
                        : reason === "unchanged"
                          ? "text-muted-foreground"
                          : "text-warning"
                    }
                  >
                    {t(`board.${reason}`)}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
          {rows.length !== selection.size ? <p role="status">{t("board.unavailable")}</p> : null}
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={onClose} disabled={saving}>
              {t(results.size ? "board.close" : "board.cancel")}
            </Button>
            {!results.size || saving ? (
              <Button size="sm" onClick={() => void apply()} disabled={!ready}>
                {t(saving ? "board.saving" : "board.apply")}
              </Button>
            ) : null}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
