import { useState } from "react";
import { Pressable, View } from "react-native";
import {
  IconCoin,
  IconStack2,
  IconBrain,
  IconDatabase,
  IconSparkles,
  IconAlertCircle,
} from "../../../components/icons";
import type { MergedUsageSummary } from "@ryco/client-runtime/usage";
import { AppText as Text } from "../../../components/AppText";
import {
  DEFAULT_RECORDED_USAGE_CHOICES,
  describeRecordedUsage,
  toggleUsageProvider,
  USAGE_BREAKDOWN_OPTIONS,
  USAGE_METRIC_OPTIONS,
  type RecordedUsageChoices,
  type UsageCoverageFact,
} from "@ryco/mobile-core/features/usage/model/recordedUsagePresentation";
import { MiniMetric, Note, Panel, Toggle, useStatisticsPalette } from "./StatisticsParts";
import { UsageCostByType } from "./UsageCostByType";
import { UsageProviderChart } from "./UsageProviderChart";

const COVERAGE_ICONS = {
  sources: IconDatabase,
  scan: IconSparkles,
  pricing: IconCoin,
  state: IconAlertCircle,
} satisfies Record<UsageCoverageFact, unknown>;

export function UsageStatistics({ summary }: { summary: MergedUsageSummary }) {
  const colors = useStatisticsPalette();
  const [choices, setChoices] = useState(DEFAULT_RECORDED_USAGE_CHOICES);
  const choose = (change: Partial<RecordedUsageChoices>) =>
    setChoices((current) => ({ ...current, ...change }));
  const usage = describeRecordedUsage(summary, choices);
  const { imports, cost, chart } = usage;
  return (
    <View style={{ gap: 32 }}>
      <View style={{ gap: 16 }}>
        <View
          style={{
            alignSelf: "flex-start",
            flexWrap: "wrap",
            flexDirection: "row",
            padding: 2,
            borderWidth: 1,
            borderColor: colors.border,
            borderRadius: 8,
            backgroundColor: colors.card,
          }}
        >
          {usage.providers.map((provider) => (
            <Pressable
              key={provider.id}
              accessibilityRole="button"
              accessibilityState={{ selected: provider.isShown }}
              onPress={() =>
                setChoices((current) => ({
                  ...current,
                  providers: toggleUsageProvider(current.providers, provider.id),
                }))
              }
              style={{
                flexDirection: "row",
                gap: 6,
                alignItems: "center",
                paddingHorizontal: 10,
                height: 30,
                borderRadius: 6,
                backgroundColor: provider.isShown ? colors.accent : "transparent",
              }}
            >
              <View
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 3,
                  backgroundColor: provider.color,
                }}
              />
              <Text
                style={{
                  fontSize: 12,
                  color: provider.isShown ? colors.foreground : colors.muted,
                }}
              >
                {provider.label}
              </Text>
            </Pressable>
          ))}
        </View>
        <Text style={{ fontSize: 14, lineHeight: 22.75, color: colors.muted }}>{usage.intro}</Text>
      </View>
      {usage.issues.map((issue) => (
        <Note key={issue.id}>{issue.text}</Note>
      ))}
      {imports ? (
        <Panel title={imports.title}>
          <Note>{imports.note}</Note>
          {imports.totals.map((total) => (
            <Text key={total}>{total}</Text>
          ))}
          {imports.rows.map((row) => (
            <View
              key={row.id}
              style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}
            >
              <Text style={{ flex: 1, fontSize: 12 }}>{row.label}</Text>
              <Text style={{ fontSize: 12 }}>{row.value}</Text>
            </View>
          ))}
          {imports.paging ? (
            <View style={{ flexDirection: "row", gap: 16, alignItems: "center" }}>
              <Pressable
                accessibilityRole="button"
                disabled={imports.paging.previous === null}
                onPress={() => choose({ importPage: imports.paging?.previous ?? 0 })}
              >
                <Text>Previous</Text>
              </Pressable>
              <Text>{imports.paging.label}</Text>
              <Pressable
                accessibilityRole="button"
                disabled={imports.paging.next === null}
                onPress={() => choose({ importPage: imports.paging?.next ?? 0 })}
              >
                <Text>Next</Text>
              </Pressable>
            </View>
          ) : null}
        </Panel>
      ) : null}
      {usage.empty ? (
        <Panel title={usage.empty.title}>
          <Note>{usage.empty.detail}</Note>
        </Panel>
      ) : (
        <>
          <View
            style={{
              borderRadius: 16,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.card,
              overflow: "hidden",
            }}
          >
            <View
              style={{
                padding: 24,
                gap: 24,
                borderBottomWidth: 1,
                borderBottomColor: colors.border,
              }}
            >
              <View>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <IconCoin size={14} color={colors.muted} />
                  <Text
                    className="font-ryco-bold"
                    style={{ fontSize: 11, letterSpacing: 1.32, color: colors.muted }}
                  >
                    {cost.title}
                  </Text>
                </View>
                <Text
                  className="font-ryco-bold"
                  selectable
                  style={{
                    fontSize: 40,
                    letterSpacing: -1.8,
                    marginTop: 20,
                    color: colors.foreground,
                  }}
                >
                  {cost.value}
                </Text>
                <View style={{ marginTop: 12 }}>
                  <Note>{cost.note}</Note>
                </View>
              </View>
              <View
                style={{
                  borderTopWidth: 1,
                  borderTopColor: colors.border,
                  paddingTop: 20,
                  gap: 16,
                }}
              >
                {cost.facts.map(({ label, value }) => (
                  <View
                    key={label}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 16,
                      justifyContent: "space-between",
                    }}
                  >
                    <Text style={{ color: colors.muted, fontSize: 12, flexShrink: 1 }}>
                      {label}
                    </Text>
                    <Text className="font-ryco-medium" style={{ fontSize: 12 }}>
                      {value}
                    </Text>
                  </View>
                ))}
                <UsageCostByType split={cost.byType} />
              </View>
            </View>
            <View style={{ padding: 16 }}>
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                  marginBottom: 8,
                }}
              >
                <View style={{ flexShrink: 1 }}>
                  <Text className="font-ryco-bold" style={{ fontSize: 14 }}>
                    {chart.title}
                  </Text>
                  <Text style={{ fontSize: 11, color: colors.muted, marginTop: 3 }}>
                    {chart.detail}
                  </Text>
                </View>
                <Toggle
                  label="Usage metric"
                  value={choices.metric}
                  onChange={(metric) => choose({ metric })}
                  options={USAGE_METRIC_OPTIONS}
                />
              </View>
              <UsageProviderChart points={usage.points} metric={choices.metric} />
            </View>
          </View>
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              borderTopWidth: 1,
              borderBottomWidth: 1,
              borderColor: colors.border,
            }}
          >
            {usage.metrics.map(({ label, value, detail }) => (
              <View
                key={label}
                style={{
                  width: "50%",
                  paddingHorizontal: 16,
                  paddingVertical: 20,
                  borderRightWidth: 1,
                  borderColor: colors.border,
                }}
              >
                <MiniMetric label={label} value={value} {...(detail === null ? {} : { detail })} />
              </View>
            ))}
          </View>
          <Panel
            title="Breakdown"
            icon={<IconStack2 size={14} color={colors.muted} />}
            flush
            action={
              <Toggle
                label="Breakdown"
                value={choices.breakdown}
                onChange={(breakdown) => choose({ breakdown })}
                options={USAGE_BREAKDOWN_OPTIONS}
              />
            }
          >
            {usage.breakdown.map((row) => (
              <View
                key={row.id}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 12,
                  paddingHorizontal: 16,
                  paddingVertical: 14,
                  borderBottomWidth: 1,
                  borderBottomColor: colors.border,
                }}
              >
                <View style={{ flex: 1 }}>
                  <Text numberOfLines={1} className="font-ryco-medium" style={{ fontSize: 14 }}>
                    {row.title}
                  </Text>
                  <Text style={{ fontSize: 11, marginTop: 2, color: colors.muted }}>
                    {row.detail}
                  </Text>
                </View>
                <View style={{ alignItems: "flex-end" }}>
                  <Text className="font-ryco-medium" style={{ fontSize: 14 }}>
                    {row.tokens}
                  </Text>
                  <Text style={{ fontSize: 11, color: colors.muted }}>{row.tokensDetail}</Text>
                </View>
                <View style={{ alignItems: "flex-end", minWidth: 76 }}>
                  <Text className="font-ryco-medium" style={{ fontSize: 14 }}>
                    {row.cost}
                  </Text>
                  <Text style={{ fontSize: 11, color: colors.muted }}>{row.costDetail}</Text>
                </View>
              </View>
            ))}
          </Panel>
          <Panel title="Coverage & estimates" icon={<IconBrain size={14} color={colors.muted} />}>
            {usage.coverage.map((item) => {
              const CoverageIcon = COVERAGE_ICONS[item.id];
              return (
                <View key={item.label} style={{ flexDirection: "row", gap: 12 }}>
                  <View
                    style={{
                      width: 32,
                      height: 32,
                      borderRadius: 8,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: colors.accent,
                    }}
                  >
                    <CoverageIcon size={16} color={colors.muted} />
                  </View>
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text style={{ fontSize: 12, color: colors.muted }}>{item.label}</Text>
                    <Text className="font-ryco-medium" style={{ fontSize: 14 }}>
                      {item.value}
                    </Text>
                    <Text style={{ fontSize: 11, lineHeight: 18, color: colors.muted }}>
                      {item.detail}
                    </Text>
                  </View>
                </View>
              );
            })}
          </Panel>
        </>
      )}
    </View>
  );
}
