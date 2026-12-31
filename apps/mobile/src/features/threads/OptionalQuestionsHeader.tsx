import { useState } from "react";
import { Pressable, View } from "react-native";

import type { PendingUserInput } from "@ryco/client-runtime/state/session";
import {
  canDismissOptionalQuestion,
  clearQuestionDraft,
  dismissOptionalQuestions,
  questionDraftKey,
} from "@ryco/client-runtime/state/user-input";
import type { EnvironmentId, ThreadId } from "@ryco/contracts";

import { AppText as Text } from "../../components/AppText";
import { answerThreadUserInput } from "./threadRequestAnswers";

/**
 * Over a thread's optional questions once more than one waits: how many there are, and one press
 * that dismisses them all. They outlive their turns, so a long thread can collect many.
 */
export function OptionalQuestionsHeader(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly userInputs: ReadonlyArray<PendingUserInput>;
  /** Cached/degraded threads show the questions but cannot dismiss them. */
  readonly disabled: boolean;
}) {
  const { environmentId, threadId, userInputs } = props;
  const [dismissing, setDismissing] = useState(false);
  const [refused, setRefused] = useState(0);
  if (userInputs.length < 2) return null;
  const canDismiss = !props.disabled && !dismissing && userInputs.some(canDismissOptionalQuestion);

  const dismissAll = async () => {
    if (!canDismiss) return;
    setDismissing(true);
    setRefused(0);
    const result = await dismissOptionalQuestions(userInputs, (userInput) =>
      answerThreadUserInput({ environmentId, threadId, userInput, answers: {} }),
    );
    for (const { requestId, userInputIdentity } of result.dismissed)
      clearQuestionDraft(
        questionDraftKey({ environmentId, threadId, requestId, userInputIdentity }),
      );
    setRefused(result.refused);
    setDismissing(false);
  };

  return (
    <View className="mx-4 mt-1.5">
      <View className="flex-row items-center justify-between">
        <Text className="text-xs font-ryco-bold text-foreground-muted">
          {`${userInputs.length} optional questions`}
        </Text>
        <Pressable
          accessibilityRole="button"
          disabled={!canDismiss}
          onPress={() => void dismissAll()}
          className="min-h-11 justify-center px-2 active:opacity-70 disabled:opacity-40"
        >
          <Text className="text-sm text-foreground">Dismiss all</Text>
        </Pressable>
      </View>
      {refused > 0 ? (
        <Text className="font-sans text-sm text-danger">
          Some questions could not be dismissed. Reconnect and try again.
        </Text>
      ) : null}
    </View>
  );
}
