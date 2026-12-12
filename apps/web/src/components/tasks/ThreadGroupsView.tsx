import { scopedThreadKey } from "@ryco/client-runtime/scoped";
import {
  LOCAL_TASK_MAX_LINKS,
  LOCAL_TASK_TITLE_MAX_LENGTH,
  type ScopedThreadRef,
  type EnvironmentId,
} from "@ryco/contracts";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  type LocalTaskPatch,
  compareThreadGroups,
  groupAttentionCount,
  groupChatOptions,
  groupMembers,
  groupThreadLink,
  isThreadGroup,
  swapGroupMembers,
  type GroupChat,
  type GroupTask,
  type TaskSaveResult,
} from "@ryco/client-runtime/state/tasks";

type GroupPatch = Pick<LocalTaskPatch, "links" | "threadGroup">;

interface Props {
  readonly owner: EnvironmentId;
  readonly ownerName: string;
  readonly chats: ReadonlyMap<string, GroupChat>;
  readonly tasks: ReadonlyArray<GroupTask>;
  readonly truncated: boolean;
  readonly message: string | null;
  readonly onUpdate: (task: GroupTask, patch: GroupPatch) => Promise<TaskSaveResult>;
  readonly onCreate: (title: string) => Promise<string | null>;
  readonly onOpenThread: (ref: ScopedThreadRef) => void;
  readonly onOpenTask: (taskId: string) => void;
}

const statusText = {
  "needs-you": "Needs you",
  running: "Running",
  starting: "Starting",
  review: "Ready",
  failed: "Failed",
  unavailable: "Unavailable",
};

function MemberPicker({
  owner,
  ownerName,
  chats,
  task,
  onUpdate,
  saving,
}: Props & { task: GroupTask; saving: boolean }) {
  const [query, setQuery] = useState("");
  const options = useMemo(
    () => groupChatOptions(chats, groupMembers(owner, task, chats), query),
    [owner, task, chats, query],
  );
  if (task.links.length >= LOCAL_TASK_MAX_LINKS)
    return (
      <p className="p-3 text-xs">
        This task has reached its limit of {LOCAL_TASK_MAX_LINKS} links.
      </p>
    );
  return (
    <div className="mt-2 space-y-2 rounded-lg bg-muted/40 p-3">
      <Input
        aria-label="Find a thread"
        placeholder="Search title, project or machine"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <p className="text-xs text-muted-foreground">
        Showing connected machines. Adding a thread saves its reference on {ownerName}.
      </p>
      <div className="max-h-56 overflow-y-auto">
        {options.map((chat) => (
          <button
            key={scopedThreadKey(chat.ref)}
            type="button"
            disabled={saving}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent"
            onClick={() =>
              onUpdate(task, { links: [...task.links, groupThreadLink(owner, chat.ref)] })
            }
          >
            <PlusIcon className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{chat.title}</span>
            <span className="max-w-[46%] truncate text-xs text-muted-foreground">
              {[chat.machine, chat.project].filter(Boolean).join(" · ")}
            </span>
          </button>
        ))}
        {!options.length && (
          <p className="py-2 text-xs text-muted-foreground">No other matching threads.</p>
        )}
      </div>
    </div>
  );
}

function GroupCard(
  props: Props & { task: GroupTask; open: boolean; onToggle: () => void; saving: boolean },
) {
  const { task, open, onToggle, owner, chats, onUpdate, onOpenTask, onOpenThread, message } = props;
  const [adding, setAdding] = useState(false);
  const members = groupMembers(owner, task, chats);
  const attention = groupAttentionCount(members);
  const pinned = task.threadGroup === "pinned";
  const pinLabel = pinned ? "Unpin group" : "Pin group";
  const Pin = pinned ? PinOffIcon : PinIcon;
  const writable = message === null && !props.truncated && !props.saving;
  return (
    <section className="rounded-xl border border-border/70 bg-background">
      <div className="flex items-center gap-2 px-3 py-2">
        <button
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          type="button"
          aria-expanded={open}
          onClick={onToggle}
        >
          <ChevronRightIcon className={open ? "size-4 shrink-0 rotate-90" : "size-4 shrink-0"} />
          {pinned && (
            <PinIcon aria-label="Pinned" className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="min-w-0 flex-1 truncate font-medium">{task.title}</span>
          {task.state === "done" && <span className="text-xs text-muted-foreground">Done</span>}
          {attention > 0 && (
            <span className="text-xs text-warning">
              {attention} {attention === 1 ? "needs" : "need"} attention
            </span>
          )}
          <span className="text-xs text-muted-foreground">
            {members.length} {members.length === 1 ? "thread" : "threads"}
          </span>
        </button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={pinLabel}
          title={pinLabel}
          disabled={!writable}
          onClick={() => onUpdate(task, { threadGroup: pinned ? "listed" : "pinned" })}
        >
          <Pin className="size-3.5" />
        </Button>
      </div>
      {open && (
        <div className="border-t border-border/50 px-3 py-2">
          <ol className="space-y-1">
            {members.map(({ key, chat, index }, i) => {
              const prev = members[i - 1]?.index;
              const next = members[i + 1]?.index;
              const title = chat?.title ?? "Unavailable thread";
              return (
                <li key={key} className="flex items-center gap-1">
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-2 rounded px-2 py-1.5 text-left enabled:hover:bg-accent disabled:text-muted-foreground"
                    disabled={!chat}
                    onClick={() => chat && onOpenThread(chat.ref)}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{title}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {chat
                          ? [chat.machine, chat.project].filter(Boolean).join(" · ")
                          : "Offline, hidden or removed"}
                      </span>
                    </span>
                    {chat && (
                      <span className="text-xs text-muted-foreground">
                        {statusText[chat.status]}
                      </span>
                    )}
                  </button>
                  {index === null ? (
                    <span className="px-2 text-xs text-muted-foreground">Delegated</span>
                  ) : (
                    <>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        disabled={!writable || prev == null}
                        aria-label={`Move ${title} up`}
                        onClick={() =>
                          prev != null &&
                          onUpdate(task, {
                            links: swapGroupMembers(task.links, index, prev),
                          })
                        }
                      >
                        <ArrowUpIcon />
                      </Button>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        disabled={!writable || next == null}
                        aria-label={`Move ${title} down`}
                        onClick={() =>
                          next != null &&
                          onUpdate(task, {
                            links: swapGroupMembers(task.links, index, next),
                          })
                        }
                      >
                        <ArrowDownIcon />
                      </Button>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        disabled={!writable}
                        aria-label={`Unlink ${title} from task`}
                        title="Remove task link"
                        onClick={() =>
                          onUpdate(task, {
                            links: task.links.filter((_, position) => position !== index),
                          })
                        }
                      >
                        <XIcon />
                      </Button>
                    </>
                  )}
                </li>
              );
            })}
          </ol>
          <div className="mt-1 flex flex-wrap items-center gap-1">
            <Button
              size="xs"
              variant="outline"
              disabled={!writable}
              aria-expanded={adding}
              onClick={() => setAdding(!adding)}
            >
              {adding ? "Close picker" : "Add threads"}
            </Button>
            <Button size="xs" variant="ghost" onClick={() => onOpenTask(task.taskId)}>
              Open task
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={!writable}
              title="Keep the task and all its links"
              onClick={() => onUpdate(task, { threadGroup: "off" })}
            >
              Stop grouping
            </Button>
          </div>
          {adding && !message && !props.truncated && <MemberPicker {...props} />}
        </div>
      )}
    </section>
  );
}

export function ThreadGroupsView(props: Props) {
  const { tasks, ownerName, onCreate, onUpdate, message } = props;
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [outcome, setOutcome] = useState<TaskSaveResult | "saving" | null>(null);
  const saving = creating || outcome === "saving";
  const readOnly = message !== null || props.truncated;
  const save = async (task: GroupTask, patch: GroupPatch): Promise<TaskSaveResult> => {
    if (readOnly || saving) return "unavailable";
    setOutcome("saving");
    const result = await onUpdate(task, patch).catch(() => "unconfirmed" as const);
    setOutcome(result);
    return result;
  };
  const [limit, setLimit] = useState(40);
  const text = query.trim();
  const matches = useMemo(
    () => tasks.filter((task) => task.title.toLowerCase().includes(text.toLowerCase())),
    [tasks, text],
  );
  const groups = useMemo(
    () => matches.filter(isThreadGroup).toSorted(compareThreadGroups),
    [matches],
  );
  const visible = groups.slice(0, limit);
  const selected = groups.find((task) => task.taskId === expanded);
  if (selected && !visible.includes(selected)) visible.unshift(selected);
  const existing = text ? matches.filter((task) => !isThreadGroup(task)).slice(0, 6) : [];
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-3 px-5 py-5 text-sm">
        <header>
          <h2 className="font-semibold">Thread groups on {ownerName}</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Group chats across machines using a task. Pinning a group changes its place here.
            Stopping a group keeps the task and its chats.
          </p>
        </header>
        {message && (
          <p role="status" className="text-xs text-muted-foreground">
            {message}
          </p>
        )}
        {props.truncated && (
          <p role="status" className="text-xs text-warning">
            Only part of this machine’s task list is available. Editing requires the complete list.
          </p>
        )}
        {outcome === "saving" ? (
          <p role="status" className="text-xs text-muted-foreground">
            Saving group…
          </p>
        ) : outcome && outcome !== "saved" ? (
          <p role="alert" className="text-xs text-warning">
            {outcome === "changed"
              ? "Task changed. Review the current group before editing again."
              : outcome === "unavailable"
                ? "This machine is unavailable for editing."
                : "Group change not confirmed. Check the latest group before trying again."}
          </p>
        ) : null}
        <form
          className="flex items-center gap-2"
          onSubmit={async (event) => {
            event.preventDefault();
            if (readOnly || !text || saving) return;
            setOutcome(null);
            setCreating(true);
            const id = await onCreate(text).finally(() => setCreating(false));
            if (id) {
              setQuery("");
              setExpanded(id);
              setLimit(40);
            }
          }}
        >
          <Input
            aria-label="Group or task name"
            placeholder="Find a task or name a new group"
            maxLength={LOCAL_TASK_TITLE_MAX_LENGTH}
            value={query}
            disabled={saving}
            onChange={(event) => {
              setQuery(event.target.value);
              setLimit(40);
            }}
          />
          <Button type="submit" size="sm" disabled={readOnly || !text || saving}>
            <PlusIcon />
            New group
          </Button>
        </form>
        {existing.length > 0 && !readOnly && (
          <div className="space-y-1">
            <p className="text-xs text-muted-foreground">Use an existing task</p>
            {existing.map((task) => (
              <button
                type="button"
                className="block w-full truncate rounded px-2 py-1 text-left hover:bg-accent"
                key={task.taskId}
                disabled={saving}
                onClick={async () => {
                  if ((await save(task, { threadGroup: "listed" })) !== "saved") return;
                  setQuery("");
                  setExpanded(task.taskId);
                  setLimit(40);
                }}
              >
                {task.title}
              </button>
            ))}
          </div>
        )}
        {visible.map((task) => (
          <GroupCard
            key={task.taskId}
            {...props}
            onUpdate={save}
            saving={saving}
            task={task}
            open={expanded === task.taskId}
            onToggle={() => setExpanded(expanded === task.taskId ? null : task.taskId)}
          />
        ))}
        {groups.length > limit && (
          <Button variant="outline" size="sm" onClick={() => setLimit(limit + 40)}>
            Show more groups
          </Button>
        )}
        {!groups.length && !readOnly && (
          <p className="rounded-lg border border-dashed p-6 text-center text-muted-foreground">
            {text ? "No matching groups." : "Create a group or search for a task to get started."}
          </p>
        )}
      </div>
    </div>
  );
}
