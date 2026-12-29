import { View } from "react-native";
import type { describeCostByType } from "@ryco/mobile-core/features/usage/model/recordedUsagePresentation";
import { AppText as Text } from "../../../components/AppText";
import { Note, useStatisticsPalette } from "./StatisticsParts";

/**
 * Estimated cost by token type in the usage cost card: one stacked share bar, a legend, the
 * Fast-mode premium and what could not be split. Renders nothing when nothing is split.
 */
export function UsageCostByType({ split }: { split: ReturnType<typeof describeCostByType> }) {
  const colors = useStatisticsPalette();
  if (split === null) return null;
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 16, gap: 12 }}>
      <Text className="font-ryco-medium" style={{ fontSize: 12 }}>
        {split.title}
      </Text>
      <View
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
        style={{
          flexDirection: "row",
          height: 8,
          gap: 1,
          borderRadius: 4,
          overflow: "hidden",
          backgroundColor: colors.accent,
        }}
      >
        {split.shares.map((entry) => (
          <View
            key={entry.id}
            style={{
              flexGrow: entry.share,
              flexBasis: 0,
              backgroundColor: entry.color,
            }}
          />
        ))}
      </View>
      <View style={{ gap: 8 }}>
        {split.shares.map((entry) => (
          <View
            key={entry.id}
            accessible
            style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
          >
            <View
              style={{
                width: 8,
                height: 8,
                borderRadius: 2,
                backgroundColor: entry.color,
              }}
            />
            <Text style={{ flex: 1, fontSize: 12, color: colors.muted }}>{entry.label}</Text>
            <Text className="font-ryco-medium" style={{ fontSize: 12 }}>
              {entry.cost}
            </Text>
            <Text style={{ minWidth: 36, fontSize: 12, color: colors.muted, textAlign: "right" }}>
              {entry.percent}
            </Text>
          </View>
        ))}
      </View>
      {split.speedPremium ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
          <Text style={{ flex: 1, fontSize: 12, color: colors.muted }}>
            {split.speedPremium.label}
          </Text>
          <Text className="font-ryco-medium" style={{ fontSize: 12 }}>
            {split.speedPremium.value}
          </Text>
        </View>
      ) : null}
      {split.note ? <Note>{split.note}</Note> : null}
    </View>
  );
}
