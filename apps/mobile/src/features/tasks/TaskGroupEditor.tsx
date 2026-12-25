import { scopedThreadKey } from "@ryco/client-runtime/scoped";
import {
  collectGroupChats,
  groupChatOptions,
  groupMembers,
  type GroupChat,
  type LocalTaskView,
} from "@ryco/client-runtime/state/tasks";
import { LOCAL_TASK_MAX_LINKS } from "@ryco/contracts/local-tasks";
import { useMemo, useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { useShallow } from "zustand/react/shallow";

import { SymbolView } from "../../components/AppSymbol";
import { AppText as Text } from "../../components/AppText";
import { useThemeColor } from "../../lib/useThemeColor";
import { useSharingPrivacy } from "../../state/sharingMode";
import {
  selectEnvironmentShellLive,
  selectEnvironmentState,
  useStore,
} from "../../state/threadsRuntime";
import { editTaskGroup, type TaskGroupEdit } from "./taskActions";
import type { TaskMachine } from "@ryco/mobile-core/features/tasks/model/tasksMachinesModel";

interface Props {
  readonly task: LocalTaskView;
  readonly owner: TaskMachine;
  readonly machines: ReadonlyArray<TaskMachine>;
  readonly editable: boolean;
}

function ChatLabel({ chat }: { readonly chat: GroupChat | null }) {
  return (
    <View className="flex-1 gap-0.5">
      <Text className="text-sm text-foreground" numberOfLines={2}>
        {chat?.title ?? "Unavailable thread"}
      </Text>
      <Text className="text-xs text-foreground-muted" numberOfLines={1}>
        {chat
          ? [chat.machine, chat.project].filter(Boolean).join(" · ")
          : "Offline, hidden or removed"}
      </Text>
    </View>
  );
}

// Only subscribe to the connected shells while the editor is open.
// Reading suggestions must never request a connection to another machine.
function GroupMembers({ task, owner, machines, editable }: Props) {
  const [query, setQuery] = useState("");
  const privacy = useSharingPrivacy();
  const foreground = useThemeColor("--color-foreground") as string;
  const muted = useThemeColor("--color-placeholder") as string;
  const connected = useMemo(
    () => machines.filter((machine) => machine.groupAccess !== undefined),
    [machines],
  );
  const summaries = useStore(
    useShallow((state) =>
      connected.map(({ environmentId }) =>
        selectEnvironmentShellLive(state, environmentId)
          ? selectEnvironmentState(state, environmentId).sidebarThreadSummaryById
          : null,
      ),
    ),
  );
  const projects = useStore(
    useShallow((state) =>
      connected.map(
        ({ environmentId }) => selectEnvironmentState(state, environmentId).projectById,
      ),
    ),
  );
  const chats = useMemo(
    () => collectGroupChats(connected, summaries, projects, privacy),
    [connected, summaries, projects, privacy],
  );
  const members = useMemo(
    () => groupMembers(owner.environmentId, task, chats),
    [owner.environmentId, task, chats],
  );
  const linked = members.filter(({ index }) => index !== null);
  const full = task.links.length >= LOCAL_TASK_MAX_LINKS;
  const suggestions = useMemo(
    () => (full ? [] : groupChatOptions(chats, members, query)),
    [chats, members, query, full],
  );
  const edit = (change: TaskGroupEdit) => {
    if (editable) editTaskGroup(owner.environmentId, task, change);
  };

  return (
    <View className="gap-2">
      {linked.length < members.length ? (
        <Text className="text-xs text-foreground-muted">
          Chats started from this task stay at the top. You can reorder or unlink other threads.
        </Text>
      ) : null}
      {linked.map(({ key, chat }, position) => (
        <View key={key} className="flex-row items-center border-t border-border-subtle py-1">
          <ChatLabel chat={chat} />
          {(["up", "down", "remove"] as const).map((kind) => {
            const disabled =
              !editable ||
              (kind === "up" && !position) ||
              (kind === "down" && position === linked.length - 1);
            const title = chat?.title ?? "unavailable thread";
            return (
              <Pressable
                key={kind}
                accessibilityRole="button"
                accessibilityLabel={
                  kind === "remove" ? `Unlink ${title} from task` : `Move ${title} ${kind}`
                }
                accessibilityState={{ disabled }}
                disabled={disabled}
                onPress={() => edit({ kind, key })}
                className="size-11 items-center justify-center active:opacity-60"
                style={{ opacity: disabled ? 0.25 : 1 }}
              >
                <SymbolView
                  name={
                    kind === "remove" ? "minus.circle" : kind === "up" ? "arrow.up" : "arrow.down"
                  }
                  tintColor={foreground}
                  size={16}
                />
              </Pressable>
            );
          })}
        </View>
      ))}
      {full ? (
        <Text className="text-xs text-foreground-muted">
          Remove a link to add another. A task can hold {LOCAL_TASK_MAX_LINKS} links.
        </Text>
      ) : (
        <>
          <TextInput
            accessibilityLabel="Find a thread"
            placeholder="Search title, project or machine"
            placeholderTextColor={muted}
            autoCapitalize="none"
            autoCorrect={false}
            value={query}
            onChangeText={setQuery}
            className="h-11 rounded-xl bg-subtle px-3 text-sm"
            style={{ color: foreground }}
          />
          <Text className="text-xs text-foreground-muted">
            From connected machines. Adding a thread saves its link on {owner.label}.
          </Text>
          {suggestions.map((chat) => (
            <Pressable
              key={scopedThreadKey(chat.ref)}
              accessibilityRole="button"
              accessibilityLabel={`Link ${chat.title} from ${chat.machine}`}
              disabled={!editable}
              onPress={() => edit({ kind: "add", ref: chat.ref })}
              className="min-h-12 flex-row items-center gap-2 border-t border-border-subtle py-1 active:opacity-60"
            >
              <SymbolView name="plus.circle" size={17} tintColor={foreground} />
              <ChatLabel chat={chat} />
            </Pressable>
          ))}
          {!suggestions.length ? (
            <Text className="text-sm text-foreground-muted">No other matching threads.</Text>
          ) : null}
        </>
      )}
    </View>
  );
}

export function TaskGroupEditor(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        className="min-h-11 justify-center active:opacity-60"
      >
        <Text className="text-sm font-ryco-medium text-accent">
          {open ? "Hide thread editor" : "Manage threads"}
        </Text>
      </Pressable>
      {open ? <GroupMembers {...props} /> : null}
    </>
  );
}
