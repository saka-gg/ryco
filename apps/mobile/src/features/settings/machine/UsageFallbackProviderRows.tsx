import {
  moveUsageFallbackProvider,
  setUsageFallbackProviderExcluded,
  usageFallbackProviderRows,
} from "@ryco/client-runtime/state/settings/usageFallbackSettings";
import type { ServerProvider } from "@ryco/contracts";
import type { UsageFallbackProviders } from "@ryco/contracts/settings";
import { Pressable, Switch, View } from "react-native";

import { SymbolView } from "../../../components/AppSymbol";
import { AppText as Text } from "../../../components/AppText";
import { useThemeColor } from "../../../lib/useThemeColor";

/**
 * The order in which new threads try other providers when their default account is out of
 * usage, with a switch to leave one out (`usageFallbackProviders`, stored on the machine).
 */
export function UsageFallbackProviderRows(props: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly value: UsageFallbackProviders;
  readonly disabled: boolean;
  readonly onChange: (value: UsageFallbackProviders) => void;
}) {
  const tint = useThemeColor("--color-icon-subtle") as string;
  const rows = usageFallbackProviderRows(props.providers, props.value);
  return rows.map((row, index) => {
    const move = (delta: -1 | 1) =>
      props.onChange(moveUsageFallbackProvider(rows, props.value, row.instanceId, delta));
    return (
      <View
        key={row.instanceId}
        className="flex-row items-center gap-3 border-t border-border-subtle px-5 py-3"
      >
        <Text className="w-5 text-right font-sans text-sm text-foreground-muted">{index + 1}</Text>
        <Text
          className={`min-w-0 flex-1 font-sans text-[17px] ${row.excluded ? "text-foreground-muted line-through" : "text-foreground"}`}
          numberOfLines={1}
        >
          {row.label}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Move ${row.label} up`}
          disabled={props.disabled || index === 0}
          hitSlop={6}
          onPress={() => move(-1)}
          className={index === 0 ? "opacity-30" : ""}
        >
          <SymbolView name="chevron.up" size={15} weight="semibold" tintColor={tint} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Move ${row.label} down`}
          disabled={props.disabled || index === rows.length - 1}
          hitSlop={6}
          onPress={() => move(1)}
          className={index === rows.length - 1 ? "opacity-30" : ""}
        >
          <SymbolView name="chevron.down" size={15} weight="semibold" tintColor={tint} />
        </Pressable>
        <Switch
          accessibilityLabel={`Use ${row.label} as a fallback`}
          value={!row.excluded}
          disabled={props.disabled}
          onValueChange={(included) =>
            props.onChange(setUsageFallbackProviderExcluded(props.value, row.instanceId, !included))
          }
        />
      </View>
    );
  });
}
