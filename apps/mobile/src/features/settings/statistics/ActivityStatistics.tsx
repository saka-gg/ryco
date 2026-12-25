import { useState } from "react";
import { Pressable, View } from "react-native";
import { AppText as Text } from "../../../components/AppText";
import {
  IconActivity,
  IconClock,
  IconMessages,
  IconTool,
  IconFileDiff,
  IconGitPullRequest,
} from "../../../components/icons";
import { StatisticsChart } from "./StatisticsCharts";
import type { StatisticsSnapshot } from "@ryco/contracts";
import type { StatRange } from "@ryco/client-runtime/usage";
import { ActivityHeatmap } from "./ActivityHeatmap";
import { integer } from "@ryco/mobile-core/features/usage/model/statisticsFormat";
import {
  DEFAULT_WORK_ACTIVITY_CHOICES,
  describeWorkActivity,
  WORK_ACTIVITY_METRIC_OPTIONS,
  type WorkActivityChoices,
  type WorkActivityFact,
} from "@ryco/mobile-core/features/usage/model/workActivityPresentation";
import { Choice, MiniMetric, Toggle, useStatisticsPalette, Note, Panel } from "./StatisticsParts";

const FACT_ICONS = {
  time: IconClock,
  turns: IconActivity,
  chats: IconMessages,
  tools: IconTool,
  files: IconFileDiff,
} satisfies Record<WorkActivityFact, unknown>;

export function ActivityStatistics({
  snapshot,
  range,
}: {
  snapshot: StatisticsSnapshot;
  range: StatRange;
}) {
  const colors = useStatisticsPalette();
  const [choices, setChoices] = useState(DEFAULT_WORK_ACTIVITY_CHOICES);
  const choose = (change: Partial<WorkActivityChoices>) =>
    setChoices((current) => ({ ...current, ...change }));
  const activity = describeWorkActivity(snapshot, range, choices);
  return (
    <View style={{ gap: 32 }}>
      <View className="gap-2">
        <Choice
          label="Project"
          value={choices.projectId}
          onChange={(projectId) => choose({ projectId })}
          options={activity.projectChoices}
        />
        <Choice
          label="Model"
          value={choices.modelKey}
          onChange={(modelKey) => choose({ modelKey })}
          options={activity.modelChoices}
        />
      </View>
      <Note>{activity.intro}</Note>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
        {activity.facts.map((item) => {
          const FactIcon = FACT_ICONS[item.id];
          return (
            <View
              key={item.id}
              style={{
                width: "48%",
                flexGrow: 1,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.card,
                borderRadius: 12,
                padding: 16,
                gap: 8,
              }}
            >
              <View style={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
                <FactIcon size={14} color={colors.muted} />
                <Text
                  style={{
                    fontSize: 11,
                    letterSpacing: 0.66,
                    textTransform: "uppercase",
                    color: colors.muted,
                  }}
                >
                  {item.label}
                </Text>
              </View>
              <Text
                className="font-ryco-bold"
                numberOfLines={1}
                adjustsFontSizeToFit
                style={{ fontSize: 24 }}
              >
                {item.value}
              </Text>
              <Note>{item.detail}</Note>
            </View>
          );
        })}
      </View>
      <Panel
        title="Activity rhythm"
        icon={<IconActivity size={14} color={colors.muted} />}
        action={
          <Toggle
            label="Activity metric"
            value={choices.metric}
            onChange={(metric) => choose({ metric })}
            options={WORK_ACTIVITY_METRIC_OPTIONS}
          />
        }
      >
        <ActivityHeatmap points={activity.days} prompt={activity.rhythm.prompt} />
        <View
          style={{
            flexDirection: "row",
            gap: 12,
            borderTopWidth: 1,
            borderColor: colors.border,
            paddingTop: 16,
          }}
        >
          {activity.rhythm.facts.map((fact) => (
            <MiniMetric key={fact.label} label={fact.label} value={fact.value} />
          ))}
        </View>
      </Panel>
      <Panel title="Projects" icon={<IconActivity size={14} color={colors.muted} />}>
        <ProjectBars projects={activity.projects} empty={activity.noProjects} />
      </Panel>
      <Panel title="Code changes" icon={<IconFileDiff size={14} color={colors.muted} />}>
        <View style={{ flexDirection: "row", gap: 16 }}>
          {activity.changes.facts.map((fact, index) => (
            <MiniMetric
              key={fact.label}
              label={fact.label}
              value={fact.value}
              {...(index === 0 ? {} : { tone: index === 1 ? "positive" : "negative" })}
            />
          ))}
        </View>
        <StatisticsChart
          kind="changes"
          points={activity.days.map((day) => ({
            date: day.date,
            first: day.additions,
            second: day.deletions,
          }))}
          format={integer}
        />
      </Panel>
      <Panel
        title="Source control · all time"
        icon={<IconGitPullRequest size={14} color={colors.muted} />}
        flush
      >
        <View
          style={{
            flexDirection: "row",
            gap: 12,
            padding: 16,
            borderBottomWidth: 1,
            borderColor: colors.border,
          }}
        >
          {activity.sourceControl.facts.map((fact) => (
            <MiniMetric key={fact.label} label={fact.label} value={fact.value} />
          ))}
        </View>
        {activity.sourceControl.pullRequests.length === 0 ? (
          <View style={{ padding: 32, alignItems: "center" }}>
            <Note>{activity.sourceControl.empty}</Note>
          </View>
        ) : (
          activity.sourceControl.pullRequests.map((pr) => (
            <View
              key={pr.id}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 12,
                padding: 16,
                borderBottomWidth: 1,
                borderColor: colors.border,
              }}
            >
              <IconGitPullRequest size={16} color={colors.muted} />
              <View style={{ flex: 1 }}>
                <Text className="font-ryco-medium" numberOfLines={1} style={{ fontSize: 14 }}>
                  {pr.title}
                </Text>
                <Text numberOfLines={1} style={{ fontSize: 11, color: colors.muted, marginTop: 2 }}>
                  {pr.detail}
                </Text>
              </View>
              <Text
                style={{
                  fontSize: 11,
                  borderRadius: 6,
                  paddingHorizontal: 6,
                  paddingVertical: 3,
                  backgroundColor: colors.accent,
                  color: pr.isMerged ? colors.success : colors.muted,
                }}
              >
                {pr.state}
              </Text>
            </View>
          ))
        )}
      </Panel>
    </View>
  );
}
function ProjectBars({
  projects,
  empty,
}: {
  projects: ReturnType<typeof describeWorkActivity>["projects"];
  empty: string;
}) {
  const colors = useStatisticsPalette();
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <View style={{ height: 220, justifyContent: "space-evenly" }}>
      {projects.length ? (
        projects.map((project) => (
          <Pressable
            key={project.id}
            accessibilityLabel={`${project.title}: ${project.value}`}
            onPress={() => setSelected(project.id === selected ? null : project.id)}
            style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 30 }}
          >
            <Text
              numberOfLines={1}
              style={{ width: 86, textAlign: "right", fontSize: 11, color: colors.muted }}
            >
              {project.label}
            </Text>
            <View style={{ flex: 1 }}>
              <View
                style={{
                  height: 26,
                  width: `${project.share * 100}%`,
                  backgroundColor: project.color,
                  borderTopRightRadius: 4,
                  borderBottomRightRadius: 4,
                }}
              />
              {selected === project.id ? (
                <Text
                  style={{
                    position: "absolute",
                    right: 4,
                    top: 4,
                    fontSize: 11,
                    backgroundColor: colors.card,
                    color: colors.foreground,
                  }}
                >
                  {project.value}
                </Text>
              ) : null}
            </View>
          </Pressable>
        ))
      ) : (
        <Note>{empty}</Note>
      )}
    </View>
  );
}
