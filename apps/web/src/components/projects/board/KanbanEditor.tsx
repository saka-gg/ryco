import {
  LOCAL_TASK_TITLE_MAX_LENGTH,
  LOCAL_TASK_NOTES_MAX_LENGTH,
} from "@ryco/contracts/local-tasks";
import type { ProjectCheckoutOption } from "~/projectCheckouts.logic";
import { useRef, useState } from "react";
import { isMacPlatform } from "~/lib/utils";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Dialog, DialogPopup, DialogTitle } from "../../ui/dialog";
import { BoardAutocomplete } from "./BoardAutocomplete";
import { BoardSelect } from "./BoardSelect";
import { KanbanTaskDetails } from "./KanbanTaskDetails";
import { PROJECT_BOARD } from "./taskLayouts";
import { KanbanField } from "./KanbanFields";
import { PriorityIcon } from "./PriorityIcon";
import { colors, columnColor } from "./kanbanColors";
import type { Board, Column, Card } from "./kanbanModel";

export type Edit =
  | { kind: "board"; item?: Board }
  | { kind: "column"; item?: Column }
  | { kind: "card"; item?: Card; column: Column };

// Keep the editable draft separate from incoming chat and review updates.
function currentSource(board: Board | undefined, edit: Edit) {
  if (edit.kind !== "card" || !edit.item) return;
  const { id } = edit.item;
  for (const column of board?.columns ?? []) {
    const card = column.cards.find((item) => item.id === id);
    if (card) return card.source;
  }
}

export function KanbanEditor({
  edit,
  checkout,
  board,
  error,
  close,
  save,
  remove,
  detach,
  saving,
  readOnly = false,
}: {
  edit: Edit;
  checkout: ProjectCheckoutOption;
  board: Board | undefined;
  error: string;
  close: () => void;
  save: (data: FormData) => Promise<boolean>;
  saving?: boolean;
  readOnly?: boolean;
  detach?: (() => void) | undefined;
  remove: () => void;
}) {
  const [deleting, setDeleting] = useState(false);
  const title = edit.item?.title;
  const source = currentSource(board, edit);
  const canDelete =
    edit.item &&
    (edit.kind === "card" ||
      (edit.kind === "board" ? board?.id !== PROJECT_BOARD : (board?.columns.length ?? 0) > 1));
  const [selectedColumn, setSelectedColumn] = useState(edit.kind === "card" ? edit.column.id : "");
  const titleInput = useRef<HTMLInputElement>(null);
  const [priority, setPriority] = useState(edit.kind === "card" ? (edit.item?.priority ?? "") : "");
  const color =
    edit.kind === "column"
      ? columnColor(
          edit.item ? (board?.columns.indexOf(edit.item) ?? 0) : (board?.columns.length ?? 0),
          edit.item?.color,
        )
      : null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) close();
      }}
    >
      <DialogPopup
        initialFocus={titleInput}
        className="max-w-lg overflow-y-auto p-5"
        aria-busy={saving}
      >
        <DialogTitle>
          {deleting ? "Delete" : readOnly ? "View" : edit.item ? "Edit" : "New"}{" "}
          {edit.kind === "card" ? "task" : edit.kind}
        </DialogTitle>
        {error ? <p role="alert">{error}</p> : null}
        {deleting ? (
          <div className="mt-4 space-y-4">
            <p className="text-sm wrap-anywhere">
              {edit.kind === "card" ? (
                <>
                  Delete “{title}” and its files from this project and every board? Existing chats
                  will remain. This cannot be undone.
                </>
              ) : (
                <>
                  Delete this {edit.kind} “{title}”? Its tasks will stay on the main project board.
                </>
              )}
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" disabled={saving} onClick={() => setDeleting(false)}>
                Cancel
              </Button>
              <Button variant="destructive" disabled={saving || readOnly} onClick={remove}>
                Confirm delete
              </Button>
            </div>
          </div>
        ) : null}
        <form
          hidden={deleting}
          inert={saving}
          className="mt-4 space-y-3 text-sm"
          onKeyDown={(event) => {
            if (
              (event.metaKey || event.ctrlKey) &&
              event.key === "Enter" &&
              !event.nativeEvent.isComposing &&
              !event.defaultPrevented &&
              event.target instanceof Node &&
              event.currentTarget.contains(event.target)
            ) {
              event.preventDefault();
              event.currentTarget.requestSubmit();
            }
          }}
          onSubmit={(event) => {
            event.preventDefault();
            if (!saving && !readOnly) void save(new FormData(event.currentTarget));
          }}
        >
          <fieldset disabled={readOnly} className="min-w-0 space-y-3">
            <label className="block space-y-1">
              Title
              <Input
                ref={titleInput}
                placeholder={edit.kind === "card" ? "What needs doing?" : undefined}
                name="title"
                maxLength={edit.kind === "card" ? LOCAL_TASK_TITLE_MAX_LENGTH : undefined}
                defaultValue={title}
                required
                pattern=".*\S.*"
              />
            </label>
            {color ? (
              <fieldset>
                <legend className="mb-2">Column color</legend>
                <div className="flex gap-2">
                  {Object.entries(colors).map(([name, tone]) => (
                    <input
                      type="radio"
                      name="color"
                      key={name}
                      defaultChecked={name === color}
                      value={name}
                      aria-label={name}
                      title={name}
                      className={
                        "size-5 cursor-pointer appearance-none rounded-full checked:ring-2 checked:ring-foreground checked:ring-offset-2 checked:ring-offset-background " +
                        tone.dot
                      }
                    />
                  ))}
                </div>
              </fieldset>
            ) : null}
            {edit.kind === "column" ? (
              <label className="flex items-center gap-2">
                <input type="checkbox" name="done" defaultChecked={edit.item?.done ?? false} />
                Completes tasks when moved here
              </label>
            ) : null}
            {edit.kind === "card" ? (
              <>
                <label className="block">
                  Notes
                  <textarea
                    name="notes"
                    maxLength={LOCAL_TASK_NOTES_MAX_LENGTH}
                    rows={3}
                    placeholder="Add context, requirements or next steps"
                    className="mt-1 block w-full resize-y rounded-lg border border-input bg-background px-3 py-2 text-sm outline-none placeholder:text-muted-foreground/75 focus-visible:ring-2 focus-visible:ring-ring"
                    defaultValue={edit.item?.notes}
                  />
                </label>
                <div className="grid grid-cols-3 gap-3">
                  <div className="min-w-0">
                    Column
                    <BoardSelect
                      name="column"
                      label="Column"
                      className="mt-1 w-full"
                      value={selectedColumn}
                      disabled={readOnly || !!saving}
                      onChange={setSelectedColumn}
                      options={
                        board?.columns.map((c, index) => ({
                          value: c.id,
                          label: c.title,
                          icon: (
                            <span
                              className={
                                "size-2.5 shrink-0 rounded-full " +
                                colors[columnColor(index, c.color)].dot
                              }
                            />
                          ),
                        })) ?? []
                      }
                    />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <label className="block" htmlFor="kanban-priority">
                      Priority
                    </label>
                    <BoardAutocomplete
                      id="kanban-priority"
                      name="priority"
                      value={priority}
                      onChange={setPriority}
                      options={["Highest", "High", "Medium", "Low", "Lowest"]}
                      placeholder="No priority"
                      icon={(value) => <PriorityIcon priority={value} />}
                    />
                  </div>
                  <label className="min-w-0">
                    Due date
                    <Input className="mt-1" name="due" type="date" defaultValue={edit.item?.due} />
                  </label>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <KanbanField checkout={checkout} name="tags" item={edit.item} board={board} />
                  <KanbanField
                    checkout={checkout}
                    name="assignees"
                    item={edit.item}
                    board={board}
                  />
                </div>
                <KanbanField checkout={checkout} name="links" item={edit.item} board={board} />
              </>
            ) : null}
          </fieldset>
          {source ? (
            <KanbanTaskDetails
              source={source}
              checkout={checkout}
              save={save}
              allowDraft={
                !readOnly && !board?.columns.find((column) => column.id === selectedColumn)?.done
              }
            />
          ) : null}
          <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
            {canDelete && !readOnly ? (
              <Button
                className="mr-auto text-destructive"
                type="button"
                variant="ghost"
                onClick={() => setDeleting(true)}
              >
                {edit.kind === "card" ? "Delete task" : "Delete"}
              </Button>
            ) : null}
            {edit.kind === "card" && detach && !readOnly ? (
              <Button
                type="button"
                variant="ghost"
                onClick={detach}
                title="Keep this task on the main project board"
              >
                Remove from board
              </Button>
            ) : null}
            <Button type="button" variant="ghost" onClick={close}>
              {readOnly ? "Close" : "Cancel"}
            </Button>
            {!readOnly ? (
              <Button disabled={saving} type="submit" aria-keyshortcuts="Meta+Enter Control+Enter">
                {saving ? "Saving…" : edit.item ? "Save" : "Create"}
                <kbd aria-hidden className="text-xs opacity-70">
                  {isMacPlatform(navigator.platform) ? "⌘↵" : "Ctrl ↵"}
                </kbd>
              </Button>
            ) : null}
          </div>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
