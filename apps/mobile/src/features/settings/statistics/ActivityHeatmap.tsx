import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { AppText as Text } from "../../../components/AppText";
import {
  HEATMAP_OPACITIES,
  heatmapLeadingDays,
} from "@ryco/mobile-core/features/usage/model/workActivityPresentation";
import { Note, useStatisticsPalette } from "./StatisticsParts";

export function ActivityHeatmap({
  points,
  prompt,
}: {
  points: readonly { date: string; level: number; amount: string }[];
  /** While no day is selected. */
  prompt: string;
}) {
  const colors = useStatisticsPalette();
  const [selection, setSelection] = useState<string | null>(null);
  const leading = heatmapLeadingDays(points[0]?.date);
  const cells = [...Array<null>(leading).fill(null), ...points];
  const weeks = Array.from({ length: Math.ceil(cells.length / 7) }, (_, index) =>
    cells.slice(index * 7, index * 7 + 7),
  );
  const selected = points.find((point) => point.date === selection);
  return (
    <View className="gap-2">
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <View style={{ flexDirection: "row", gap: 3 }}>
          {weeks.map((week) => (
            <View key={week.find((cell) => cell !== null)?.date} style={{ gap: 3 }}>
              {week.map((cell, day) =>
                cell ? (
                  <Pressable
                    key={cell.date}
                    onPress={() => setSelection(cell.date)}
                    accessibilityLabel={`${cell.date}: ${cell.amount}`}
                    style={{
                      width: 10,
                      height: 10,
                      borderRadius: 3,
                      backgroundColor: cell.level > 0 ? colors.primary : colors.accent,
                      opacity: cell.level > 0 ? HEATMAP_OPACITIES[cell.level] : 1,
                    }}
                  />
                ) : (
                  <View
                    key={`padding-${["sun", "mon", "tue", "wed", "thu", "fri", "sat"][day]}`}
                    style={{ width: 10, height: 10 }}
                  />
                ),
              )}
            </View>
          ))}
        </View>
      </ScrollView>
      <View
        style={{ flexDirection: "row", justifyContent: "flex-end", alignItems: "center", gap: 6 }}
      >
        <Text style={{ fontSize: 11, color: colors.muted }}>Less</Text>
        {HEATMAP_OPACITIES.map((opacity) => (
          <View
            key={opacity}
            style={{
              width: 10,
              height: 10,
              borderRadius: 3,
              backgroundColor: opacity === 0 ? colors.accent : colors.primary,
              opacity: opacity || 1,
            }}
          />
        ))}
        <Text style={{ fontSize: 11, color: colors.muted }}>More</Text>
      </View>
      <Note>{selected ? `${selected.date} · ${selected.amount}` : prompt}</Note>
    </View>
  );
}
