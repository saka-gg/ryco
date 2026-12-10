import type { NewDraftUsageFallbackCopy } from "@ryco/client-runtime/state/settings/usageFallback";
import type { ModelSelection } from "@ryco/contracts/orchestration";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/AppText";

/**
 * A new task whose default account is out of usage: until when, what it switched to or is offered
 * instead (`describeNewDraftUsageFallback`), with the switch back or over as one tap.
 */
export function NewTaskUsageFallbackNotice(props: {
  readonly copy: NewDraftUsageFallbackCopy;
  readonly onSelect: (selection: ModelSelection) => void;
  readonly onDismiss: () => void;
}) {
  const { copy } = props;
  const action = copy.action;
  return (
    <View className="mb-4 gap-2 rounded-2xl border border-border bg-card px-3.5 py-3">
      <Text className="font-ryco-medium text-sm text-foreground">{copy.title}</Text>
      <Text className="text-sm font-sans text-foreground-muted">{copy.description}</Text>
      <View className="flex-row flex-wrap gap-x-5 gap-y-2">
        {action ? (
          <Pressable
            accessibilityRole="button"
            hitSlop={8}
            onPress={() => props.onSelect(action.selection)}
          >
            <Text className="font-ryco-medium text-sm text-foreground">{action.label}</Text>
          </Pressable>
        ) : null}
        <Pressable accessibilityRole="button" hitSlop={8} onPress={props.onDismiss}>
          <Text className="font-ryco-medium text-sm text-foreground-muted">Dismiss</Text>
        </Pressable>
      </View>
    </View>
  );
}
