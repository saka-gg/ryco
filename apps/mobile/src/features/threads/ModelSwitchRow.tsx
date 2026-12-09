import {
  describeModelSwitch,
  type ModelSwitchTimelineEntry,
} from "@ryco/client-runtime/state/session";
import type { EnvironmentId } from "@ryco/contracts/base-schemas";
import { View } from "react-native";

import { AppText as Text } from "../../components/AppText";
import { useEnvironmentServerConfigs } from "../../state/environmentServerConfigs";

/**
 * The quiet divider above the message where the model or effort changed within one provider
 * instance, in the words the web divider uses. Nothing for a change no one can see.
 */
export function ModelSwitchRow(props: {
  readonly environmentId: EnvironmentId;
  readonly marker: ModelSwitchTimelineEntry;
}) {
  const providers = useEnvironmentServerConfigs().get(props.environmentId)?.providers ?? [];
  const description = describeModelSwitch(props.marker, providers);
  if (description === null) return null;
  return (
    <View
      className="my-3 flex-row items-center gap-2 px-6"
      accessible
      accessibilityLabel={`Switched from ${description.from} to ${description.to}`}
    >
      <View className="h-px flex-1 bg-border" />
      <Text className="shrink text-2xs text-foreground-muted" numberOfLines={1}>
        {description.label}
      </Text>
      <View className="h-px flex-1 bg-border" />
    </View>
  );
}
