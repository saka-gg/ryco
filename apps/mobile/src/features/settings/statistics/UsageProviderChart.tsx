import { useState } from "react";
import { View } from "react-native";
import Svg, { Circle, Line, Path, Text as SvgText } from "react-native-svg";
import type { UsageDayPoint } from "@ryco/client-runtime/usage";
import { closestPoint, monotonePath } from "@ryco/mobile-core/features/usage/model/chartGeometry";
import {
  describeUsageChart,
  usageChartDay,
  type UsageChartMetric,
} from "@ryco/mobile-core/features/usage/model/recordedUsagePresentation";
import { AppText as Text } from "../../../components/AppText";
import { useStatisticsPalette } from "./StatisticsParts";

/** Native presentation of the shared nullable usage series. Gaps stay unavailable. */
export function UsageProviderChart({
  points,
  metric,
}: {
  readonly points: readonly UsageDayPoint[];
  readonly metric: UsageChartMetric;
}) {
  const colors = useStatisticsPalette();
  const [width, setWidth] = useState(0);
  const [selected, setSelected] = useState<number | null>(null);
  const left = 44,
    right = 10,
    top = 18,
    bottom = 30,
    height = 300;
  const plotWidth = Math.max(1, width - left - right);
  const { maximum, ticks, dates, series, prompt } = describeUsageChart(points, metric);
  const x = (index: number) =>
    left + (points.length > 1 ? index / (points.length - 1) : 0.5) * plotWidth;
  const y = (value: number) => top + (1 - value / maximum) * (height - top - bottom);
  const selectedPoint = selected === null ? undefined : points[selected];
  const day = selectedPoint && usageChartDay(selectedPoint, metric, series);
  const days = points.map((point) => usageChartDay(point, metric, series));
  return (
    <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={{ gap: 12 }}>
      {width > 0 ? (
        <View
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={day ? day.spoken : prompt}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={(event) =>
            setSelected((index) =>
              Math.max(
                0,
                Math.min(
                  points.length - 1,
                  (index ?? 0) + (event.nativeEvent.actionName === "increment" ? 1 : -1),
                ),
              ),
            )
          }
          onStartShouldSetResponder={() => true}
          onMoveShouldSetResponder={() => true}
          onResponderGrant={(event) =>
            setSelected(closestPoint(event.nativeEvent.locationX, left, plotWidth, points.length))
          }
          onResponderMove={(event) =>
            setSelected(closestPoint(event.nativeEvent.locationX, left, plotWidth, points.length))
          }
        >
          <Svg width={width} height={height}>
            {ticks.map(({ value }) => (
              <Line
                key={value}
                x1={left}
                x2={width - right}
                y1={y(value)}
                y2={y(value)}
                stroke={colors.border}
                strokeDasharray="3 5"
              />
            ))}
            {ticks.map(({ value, label }) => (
              <SvgText
                key={value}
                x={left - 8}
                y={y(value) + 3}
                fill={colors.muted}
                textAnchor="end"
                fontSize={10}
              >
                {label}
              </SvgText>
            ))}
            {dates.map(({ index, label }) => (
              <SvgText
                key={index}
                x={x(index)}
                y={height - 7}
                fill={colors.muted}
                textAnchor={index === 0 ? "start" : index === points.length - 1 ? "end" : "middle"}
                fontSize={10}
              >
                {label}
              </SvgText>
            ))}
            {series.flatMap((provider, position) => {
              const segments: { x: number; y: number }[][] = [[]];
              days.forEach(({ values }, index) => {
                const value = values[position] ?? null;
                if (value === null) {
                  if (segments.at(-1)!.length) segments.push([]);
                } else segments.at(-1)!.push({ x: x(index), y: y(value) });
              });
              return segments
                .filter((segment) => segment.length)
                .map((segment) =>
                  segment.length === 1 ? (
                    <Circle
                      key={`${provider.id}:${segment[0]!.x}`}
                      cx={segment[0]!.x}
                      cy={segment[0]!.y}
                      r={3}
                      fill={provider.color}
                    />
                  ) : (
                    <Path
                      key={`${provider.id}:${segment[0]!.x}`}
                      d={monotonePath(segment)}
                      fill="none"
                      stroke={provider.color}
                      strokeWidth={1.75}
                    />
                  ),
                );
            })}
            {selected !== null && day ? (
              <Line
                x1={x(selected)}
                x2={x(selected)}
                y1={top}
                y2={height - bottom}
                stroke={colors.muted}
                strokeDasharray="3 3"
              />
            ) : null}
          </Svg>
        </View>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
        {series.map((provider, position) => (
          <View key={provider.id} style={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
            <View
              style={{
                width: 8,
                height: 8,
                borderRadius: 2,
                backgroundColor: provider.color,
              }}
            />
            <Text style={{ fontSize: 11, color: colors.muted }}>
              {provider.label}
              {day ? ` ${day.texts[position]}` : ""}
            </Text>
          </View>
        ))}
      </View>
      {day ? <Text style={{ fontSize: 11, color: colors.muted }}>{day.label}</Text> : null}
    </View>
  );
}
