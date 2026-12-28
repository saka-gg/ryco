import { temporaryChatMessages } from "@ryco/client-runtime/i18n/messages/temporaryChat";
import {
  describeTemporaryThread,
  temporaryStatusTickMs,
  type SidebarThreadSummary,
} from "@ryco/client-runtime/state/threads";
import { statusText } from "@ryco/client-runtime/state/threads/temporaryThreadWords";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/AppSymbol";
import { AppText as Text } from "../../components/AppText";
import { useTranslation } from "../../i18n";
import { useThemeColor } from "../../lib/useThemeColor";

/**
 * Under a temporary chat's header: when its node deletes it, and Keep
 * (docs/temporary-chats.md). Nothing for an ordinary chat.
 */
export function TemporaryChatBanner(props: {
  readonly thread: SidebarThreadSummary;
  readonly disabled: boolean;
  readonly onKeep: () => void;
}) {
  const t = useTranslation(temporaryChatMessages);
  const iconColor = useThemeColor("--color-icon-subtle");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const status = describeTemporaryThread(props.thread, nowMs);
  const tickMs = status === null ? null : temporaryStatusTickMs(status, nowMs);
  useEffect(() => {
    if (tickMs === null) return;
    const timer = setInterval(() => setNowMs(Date.now()), tickMs);
    return () => clearInterval(timer);
  }, [tickMs]);
  if (status === null) return null;
  return (
    <View
      testID="thread-temporary-banner"
      className="mx-4 flex-row items-center gap-2 rounded-2xl bg-card py-2 pl-3.5 pr-2"
    >
      <SymbolView name="timer" size={14} tintColor={iconColor as string} type="monochrome" />
      <View className="min-w-0 flex-1">
        <Text className="font-ryco-medium text-xs text-foreground" numberOfLines={1}>
          {t("title")}
        </Text>
        <Text className="text-2xs text-foreground-muted" numberOfLines={2}>
          {statusText(t, status, nowMs)}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("keep.action")}
        accessibilityState={{ disabled: props.disabled }}
        disabled={props.disabled}
        onPress={props.onKeep}
        hitSlop={6}
        className={`rounded-full border border-border px-3 py-1.5 ${
          props.disabled ? "opacity-50" : "active:opacity-70"
        }`}
      >
        <Text className="font-ryco-medium text-xs text-foreground">{t("keep.short")}</Text>
      </Pressable>
    </View>
  );
}
