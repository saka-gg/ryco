import type { ProjectCheckoutOption } from "~/projectCheckouts.logic";
import * as Schema from "effect/Schema";
import { Suspense, useState, useEffect, useMemo } from "react";
import {
  Columns3Icon,
  PlusIcon,
  PencilIcon,
  ImportIcon,
  ChevronDownIcon,
  ListPlusIcon,
  ServerIcon,
} from "lucide-react";
import { getLocalStorageItem, setLocalStorageItem } from "~/hooks/useLocalStorage";
import { preloadableLazy } from "~/lib/preloadableLazy";
import { randomUUID } from "~/lib/utils";
import { errorMessage } from "~/lib/errorMessage";
import { Button } from "../../ui/button";
import { Menu, MenuTrigger, MenuPopup, MenuItem } from "../../ui/menu";
import { TaskBoardReader } from "../../tasks/useTaskBoard";
import { BoardFilters, matchesCard, noFilters } from "./BoardFilters";
import { BoardSelect } from "./BoardSelect";
import { SearchPicker } from "../../ui/search-picker";
import { PriorityIcon } from "./PriorityIcon";
import { useBoardConnection } from "./boardConnection";
import GitHubBoard from "./GitHubBoard";
import { KanbanEditor, type Edit } from "./KanbanEditor";
import { KanbanColumns } from "./KanbanColumns";
import { KanbanList } from "./KanbanList";
import {
  cardLink,
  Boards,
  newBoard,
  copyBoard,
  putCard,
  type Board,
  type Card,
} from "./kanbanModel";
import { linkImported, PROJECT_BOARD, saveInput } from "./taskLayouts";
import { useKanbanNode } from "./useKanbanNode";

const ProjectTasks = preloadableLazy(() => import("./ProjectTasks").then((m) => m.ProjectTasks));
const JiraImport = preloadableLazy(() => import("./JiraImport").then((m) => m.JiraImport));
const TaskImport = preloadableLazy(() =>
  import("../../tasks/TaskImport").then((m) => m.TaskImport),
);

type Scope = {
  checkout: ProjectCheckoutOption;
  list: boolean;
  taskId?: string | undefined;
  clearTask: () => void;
};
export function Kanban(props: Scope) {
  const { checkout } = props;
  const { owner } = useBoardConnection(checkout.environmentId);
  if (!owner) return <p className="p-5">Sign in to open Kanban.</p>;
  const storageKey =
    "ryco:kanban:v1:" + JSON.stringify([owner, checkout.environmentId, checkout.projectId]);
  return <Workspace key={storageKey} {...props} storageKey={storageKey} />;
}

function Workspace({
  storageKey,
  checkout,
  list,
  taskId,
  clearTask,
}: Scope & { storageKey: string }) {
  const scope = { environmentId: checkout.environmentId, projectId: checkout.projectId };
  const node = useKanbanNode(checkout);
  const { boards, revision, layouts, saving } = node;
  const [legacy] = useState(() => {
    try {
      return getLocalStorageItem(storageKey, Boards) ?? [];
    } catch {
      return null;
    }
  });
  const activeKey = storageKey + ":active";
  const [selected, setSelected] = useState(() => {
    try {
      return getLocalStorageItem(activeKey, Schema.String) ?? "";
    } catch {
      return "";
    }
  });
  const [filters, setFilters] = useState(noFilters);
  const [editor, setEditor] = useState<{ edit: Edit; revision: number; boardId: string } | null>(
    null,
  );
  const [preview, setPreview] = useState<"github" | "jira" | "local" | false>(false);
  const [error, setError] = useState("");
  const project = boards[0]!;
  const board = boards.find((b) => b.id === selected) ?? project;
  const editing = editor?.edit;
  const busy = saving || !node.writable;
  function select(id: string) {
    if (id !== board.id) setFilters(noFilters);
    setSelected(id);
    try {
      setLocalStorageItem(activeKey, id, Schema.String);
    } catch {
      /* The selected view is just a preference. */
    }
  }
  function edit(value: Edit) {
    setError("");
    setEditor({ edit: value, revision, boardId: board.id });
  }
  function close() {
    setEditor(null);
    setError("");
    if (taskId) clearTask();
  }
  useEffect(() => {
    if (!taskId || !node.ready || editor) return;
    setPreview(false);
    setSelected(PROJECT_BOARD);
    setFilters(noFilters);
    for (const column of project.columns) {
      const item = column.cards.find((c) => c.id === taskId);
      if (!item) continue;
      setEditor({ edit: { kind: "card", item, column }, revision, boardId: PROJECT_BOARD });
      return;
    }
    setError("This task is no longer available in this project.");
    clearTask();
  }, [taskId, node.ready, project, revision, editor, clearTask]);

  async function commit(change: () => Promise<void>, id: string) {
    if (busy) return false;
    if (editor && (editor.revision !== revision || editor.boardId !== board.id)) {
      setError(
        "The board changed on another device. Reopen this editor to use the latest version.",
      );
      return false;
    }
    try {
      await change();
      select(id);
      close();
      setPreview(false);
      return true;
    } catch (cause) {
      setError(errorMessage(cause, "Could not save your changes. Try again."));
      return false;
    }
  }

  async function update(next: Board) {
    const previous = boards.find((b) => b.id === next.id);
    const success = await commit(
      () => node.commit(saveInput(checkout.projectId, revision, layouts, previous, next)),
      next.id,
    );
    if (
      success &&
      filters.choice &&
      !next.columns.some((c) =>
        c.cards.some((item) => matchesCard(item, { ...filters, query: "" })),
      )
    )
      setFilters(noFilters);
    return success;
  }

  async function save(data: FormData) {
    if (!editing) return false;
    const field = (key: string) => String(data.get(key) ?? "").trim();
    const values = (key: string) => [
      ...new Set(
        data
          .getAll(key)
          .map((v) => String(v).trim())
          .filter(Boolean),
      ),
    ];
    const title = field("title");
    if (!title || values("links").some((url) => !cardLink(url))) {
      setError("Add a title and check the links.");
      return false;
    }
    if (editing.kind === "board")
      return update(editing.item ? { ...board, title } : newBoard(title));
    if (editing.kind === "column") {
      const fields = { title, color: field("color"), done: data.has("done") };
      const columns = editing.item
        ? board.columns.map((c) => (c.id === editing.item?.id ? { ...c, ...fields } : c))
        : [...board.columns, { ...fields, id: randomUUID(), cards: [] }];
      return update({ ...board, columns });
    }
    if (
      editing.item &&
      !board.columns.some((c) => c.cards.some((card) => card.id === editing.item?.id))
    ) {
      setError("This task is no longer on the board. Reopen Kanban to see the latest tasks.");
      return false;
    }
    const card = {
      ...editing.item,
      id: editing.item?.id ?? randomUUID(),
      title,
      notes: field("notes"),
      tags: values("tags"),
      assignees: values("assignees"),
      links: values("links"),
      priority: field("priority"),
      due: field("due"),
    };
    const success = await update(putCard(board, card, field("column")));
    if (success) setFilters(noFilters);
    return success;
  }
  function detach() {
    if (editing?.kind !== "card" || !editing.item || board.id === PROJECT_BOARD) return;
    void update({
      ...board,
      columns: board.columns.map((c) => ({
        ...c,
        cards: c.cards.filter((card) => card.id !== editing.item?.id),
      })),
    });
  }
  function remove() {
    if (!editing?.item) return;
    const id = editing.item.id;
    if (editing.kind === "board") {
      if (id !== PROJECT_BOARD)
        void commit(
          () =>
            node.commit({
              projectId: checkout.projectId,
              expectedRevision: revision,
              boards: layouts.filter((b) => b.id !== id),
            }),
          PROJECT_BOARD,
        );
    } else if (editing.kind === "column") {
      if (board.columns.length > 1)
        void update({ ...board, columns: board.columns.filter((c) => c.id !== id) });
    } else {
      const task = editing.item.task;
      if (task) void commit(() => node.commit(task), board.id);
    }
  }

  function attach(card: Card) {
    const column =
      board.columns.find((c) => !!c.done === (card.task?.state === "done")) ?? board.columns[0]!;
    void update(putCard(board, card, column.id));
    setFilters(noFilters);
  }

  const viewProps = {
    board,
    checkout,
    filters,
    edit,
    saving: busy,
    clearFilters: () => setFilters(noFilters),
  };
  const available = useMemo(() => {
    if (board.id === PROJECT_BOARD) return [];
    const placed = new Set(board.columns.flatMap((c) => c.cards.map((card) => card.id)));
    return project.columns.flatMap((c) =>
      c.cards.filter((card) => !placed.has(card.id)).map((card) => ({ key: card.id, card })),
    );
  }, [board, project]);
  if (node.supported === false)
    return (
      <Suspense fallback={<p className="p-4">Opening tasks…</p>}>
        <p className="border-b p-3 text-xs text-muted-foreground">
          Update this node to enable custom Kanban boards.
        </p>
        <ProjectTasks {...scope} />
      </Suspense>
    );
  return (
    <>
      {node.machine ? <TaskBoardReader machine={node.machine} /> : null}
      {!node.ready ? (
        <div role="status" className="m-auto max-w-md space-y-3 p-5 text-sm text-muted-foreground">
          <p>{node.failure || "Opening project tasks…"}</p>
          {node.failure ? (
            <Button variant="outline" onClick={node.reload}>
              Retry
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2.5">
            {preview ? (
              <Button
                size="sm"
                variant="outline"
                disabled={saving}
                onClick={() => {
                  setPreview(false);
                  setError("");
                }}
              >
                Back to Kanban
              </Button>
            ) : (
              <>
                <div className="flex items-center gap-1 border-r pr-2">
                  <BoardSelect
                    label="Board"
                    ghost
                    className="font-semibold"
                    value={board.id}
                    disabled={saving}
                    onChange={(id) => {
                      select(id);
                      setError("");
                    }}
                    options={boards.map((b) => ({
                      value: b.id,
                      label: b.title,
                      icon: <Columns3Icon className="size-4 text-muted-foreground" />,
                    }))}
                  />
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    className="text-muted-foreground"
                    title="Edit board"
                    aria-label="Edit board"
                    disabled={busy}
                    onClick={() => edit({ kind: "board", item: board })}
                  >
                    <PencilIcon />
                  </Button>
                </div>
                <BoardFilters board={board} filters={filters} change={setFilters} />
                <div className="ml-auto flex items-center gap-1">
                  {board.id !== PROJECT_BOARD ? (
                    <SearchPicker
                      label="Add existing task"
                      value={null}
                      disabled={busy || !available.length}
                      items={available}
                      searchText={({ card }) => card.title}
                      placeholder="Find a task"
                      empty="No matching tasks"
                      onSelect={({ card }) => attach(card)}
                      className="h-8 border border-input px-2 text-xs"
                      renderItem={({ card }) => (
                        <span className="flex min-w-0 items-center gap-2 py-1">
                          <PriorityIcon priority={card.priority} />
                          <span className="truncate">{card.title}</span>
                        </span>
                      )}
                    >
                      <ListPlusIcon className="size-4" /> Add existing
                    </SearchPicker>
                  ) : null}
                  <Button variant="ghost" disabled={busy} onClick={() => edit({ kind: "board" })}>
                    <PlusIcon />
                    New board
                  </Button>
                  <Menu>
                    <MenuTrigger disabled={busy} render={<Button variant="outline" />}>
                      <ImportIcon />
                      Import
                      <ChevronDownIcon />
                    </MenuTrigger>
                    <MenuPopup align="end">
                      <MenuItem onClick={() => setPreview("github")}>Import from GitHub</MenuItem>
                      <MenuItem onClick={() => setPreview("jira")}>Import from Jira</MenuItem>
                      {legacy?.length ? (
                        <MenuItem onClick={() => setPreview("local")}>
                          Import device boards
                        </MenuItem>
                      ) : null}
                    </MenuPopup>
                  </Menu>
                </div>
              </>
            )}
            <span
              className="flex items-center gap-1 text-xs text-muted-foreground"
              title={"Saved on " + node.machine?.label}
            >
              <ServerIcon className="size-3.5" />
              {saving ? "Saving…" : !node.writable ? "Read only" : node.machine?.label}
            </span>
          </div>
          {!legacy ? (
            <p role="alert" className="p-2 text-sm">
              Could not read the previous device boards. They have been left untouched.
            </p>
          ) : null}
          {node.failure || (error && !editing) ? (
            <p role="alert" className="p-3 text-sm text-destructive">
              {error || node.failure}
            </p>
          ) : null}
          {preview ? (
            <Suspense
              fallback={
                <p role="status" className="p-4 text-sm">
                  Opening import…
                </p>
              }
            >
              {preview === "jira" ? (
                <JiraImport
                  {...scope}
                  onCopy={(source) => void update(linkImported(copyBoard(source), project))}
                  onCancel={() => setPreview(false)}
                />
              ) : preview === "local" ? (
                <TaskImport
                  boards={legacy ?? []}
                  imported={new Set(boards.map((b) => b.id))}
                  saving={busy}
                  onCopy={(b) => void update(b)}
                />
              ) : (
                <GitHubBoard
                  {...scope}
                  onCopy={(source) => void update(linkImported(copyBoard(source), project))}
                />
              )}
            </Suspense>
          ) : list ? (
            <KanbanList key={board.id} {...viewProps} />
          ) : (
            <KanbanColumns key={board.id} {...viewProps} update={update} />
          )}
        </div>
      )}
      {editing && node.ready ? (
        <KanbanEditor
          checkout={checkout}
          edit={editing}
          board={board}
          error={error}
          close={close}
          save={save}
          remove={remove}
          saving={saving}
          readOnly={!node.writable}
          {...(board.id !== PROJECT_BOARD && editing.kind === "card" && editing.item
            ? { detach }
            : {})}
        />
      ) : null}
    </>
  );
}
