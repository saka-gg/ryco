import type { LocalTaskView, TaskSaveResult } from "@ryco/client-runtime/state/tasks";
import type { EnvironmentId } from "@ryco/contracts";
import { LOCAL_TASK_ASSIGNEE_MAX_LENGTH } from "@ryco/contracts/local-tasks";
import { useRef, useState } from "react";
import { Pressable, TextInput, View } from "react-native";

import { AppText as Text } from "../../components/AppText";
import { readEnvironmentSession } from "../../connection/environmentApi";
import { useThemeColor } from "../../lib/useThemeColor";
import { setTaskAssignee } from "./taskActions";

export function TaskAssigneeField({
  environmentId,
  task,
  editable,
}: {
  readonly environmentId: EnvironmentId;
  readonly task: LocalTaskView;
  readonly editable: boolean;
}) {
  const [draft, setDraft] = useState<{ value: string; revision: number; session: object } | null>(
    null,
  );
  const [result, setResult] = useState<TaskSaveResult | "saving" | null>(null);
  const inFlight = useRef(false);
  const foreground = useThemeColor("--color-foreground") as string;
  const muted = useThemeColor("--color-placeholder") as string;
  const pending = result === "saving";
  const stale = result === "changed" || (draft !== null && draft.revision !== task.revision);
  const canSave = editable && !stale && !pending && result !== "unconfirmed";
  const save = async (value: string) => {
    if (!draft || !canSave || inFlight.current) return;
    inFlight.current = true;
    setResult("saving");
    try {
      const outcome = await setTaskAssignee(environmentId, task, value, draft.session);
      if (outcome === "saved") setDraft(null);
      setResult(outcome);
    } catch {
      setResult("unconfirmed");
    }
    inFlight.current = false;
  };
  if (!task.assignee && !draft && !editable) return null;
  return (
    <View className="gap-1 border-t border-border-subtle px-4 py-2">
      <View className="min-h-11 flex-row items-center gap-3">
        <Text className="text-[15px] text-foreground">Assignee</Text>
        <Text className="flex-1 text-right text-sm text-foreground-muted" numberOfLines={2}>
          {task.assignee ?? "Unassigned"}
        </Text>
        {editable && !draft ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Edit assignee"
            onPress={() => {
              const session = readEnvironmentSession(environmentId);
              if (!session) return;
              setResult(null);
              setDraft({ value: task.assignee ?? "", revision: task.revision, session });
            }}
            className="min-h-11 min-w-11 items-end justify-center active:opacity-60"
          >
            <Text className="text-sm font-ryco-medium text-accent">Edit</Text>
          </Pressable>
        ) : null}
      </View>
      {draft ? (
        <>
          <TextInput
            autoFocus
            autoCorrect={false}
            editable={canSave}
            accessibilityLabel="Assignee label"
            placeholder="Name or team"
            placeholderTextColor={muted}
            className="h-11 rounded-xl bg-subtle px-3 text-sm"
            style={{ color: foreground }}
            value={draft.value}
            maxLength={LOCAL_TASK_ASSIGNEE_MAX_LENGTH}
            onChangeText={(value) => setDraft({ ...draft, value: value.replace(/\p{Cc}/gu, " ") })}
            returnKeyType="done"
            onSubmitEditing={() => void save(draft.value)}
          />
          {pending ? (
            <Text className="text-xs text-foreground-muted">Saving…</Text>
          ) : stale || result ? (
            <Text className="text-xs text-warning">
              {stale
                ? "This task changed or reconnected. Cancel and reopen to edit the current version."
                : result === "unconfirmed"
                  ? "Save not confirmed. Check the latest assignee before making another change."
                  : "Couldn’t change the assignee. Check your connection and try again."}
            </Text>
          ) : null}
          <View className="flex-row items-center gap-5">
            <Pressable
              accessibilityRole="button"
              disabled={pending}
              onPress={() => setDraft(null)}
              className="min-h-11 flex-1 justify-center active:opacity-60"
            >
              <Text className="text-sm text-foreground-muted">Cancel</Text>
            </Pressable>
            {canSave ? (
              <>
                {task.assignee ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Clear assignee"
                    onPress={() => void save("")}
                    className="min-h-11 justify-center active:opacity-60"
                  >
                    <Text className="text-sm text-danger-foreground">Clear</Text>
                  </Pressable>
                ) : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Save assignee"
                  onPress={() => void save(draft.value)}
                  className="min-h-11 justify-center active:opacity-60"
                >
                  <Text className="text-sm font-ryco-medium text-accent">Save</Text>
                </Pressable>
              </>
            ) : null}
          </View>
        </>
      ) : null}
      <Text className="text-xs text-foreground-muted">
        Local task label only. No invitations, notifications or tracker updates.
      </Text>
    </View>
  );
}
