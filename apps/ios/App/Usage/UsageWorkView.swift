import RycoDesign
import RycoRuntime
import SwiftUI

/// Work done through Ryco on one machine: time, turns, projects and changes.
struct UsageWorkView: View {
  let work: UsageContentActivity
  let days: [UsageWorkDay]

  @Environment(RycoCore.self) private var core
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x8) {
      VStack(spacing: .ryco.x2) {
        filter(work.projectLabel, choices: work.projects, selected: work.selectedProjectId) {
          core.send(UsageSelectProjectCommand(projectId: $0))
        }
        .accessibilityIdentifier("usage.project")
        filter(work.modelLabel, choices: work.models, selected: work.selectedModelId) {
          core.send(UsageSelectModelCommand(modelId: $0))
        }
        .accessibilityIdentifier("usage.model")
      }
      UsageNote(work.intro)
      facts
      rhythm
      UsagePanel(title: work.projectBars.title, glyph: .activity) {
        ProjectBars(bars: work.projectBars)
      }
      UsagePanel(title: work.changes.title, glyph: .fileDiff) {
        UsageMetrics(
          facts: work.changes.facts, colors: [.ryco.foreground, .ryco.diffAdd, .ryco.diffDel])
        UsageChangesChart(changes: work.changes, days: days)
      }
      SourceControlPanel(sourceControl: work.sourceControl)
    }
  }

  private func filter(
    _ title: String, choices: [UsageChoice], selected: String, select: @escaping (String) -> Void
  ) -> some View {
    let value = choices.first { $0.id == selected }?.label ?? selected
    return Menu {
      Picker(title, selection: Binding { selected } set: { select($0) }) {
        ForEach(choices, id: \.id) { Text($0.label).tag($0.id) }
      }
    } label: {
      HStack(spacing: .ryco.x2) {
        Text(value)
          .rycoFont(.footnote)
          .foregroundStyle(.ryco.foreground)
          .lineLimit(1)
          .frame(maxWidth: .infinity, alignment: .leading)
        RycoSymbol("chevron.up.chevron.down", size: 12).foregroundStyle(.ryco.iconSubtle)
      }
      .padding(.horizontal, .ryco.x3_5)
      .frame(minHeight: 44)
      .rycoSurface(.ryco.card, border: .ryco.border, radius: .control)
      .contentShape(.rect)
    }
    .accessibilityLabel("\(title): \(value)")
  }

  private var facts: some View {
    LazyVGrid(
      columns: Array(
        repeating: GridItem(.flexible(), spacing: .ryco.x3),
        count: typeSize.isAccessibilitySize ? 1 : 2),
      spacing: .ryco.x3
    ) {
      ForEach(work.facts, id: \.id) { fact in
        VStack(alignment: .leading, spacing: .ryco.x2) {
          HStack(spacing: .ryco.x1_5) {
            RycoGlyphIcon(glyph(of: fact.id), size: 14)
            Text(fact.label)
              .rycoFont(.micro)
              .tracking(0.66)
              .textCase(.uppercase)
              .accessibilityLabel(fact.label)
          }
          .foregroundStyle(.ryco.foregroundMuted)
          Text(fact.value)
            .rycoFont(size: 24, lineHeight: 30, .bold)
            .lineLimit(1)
            .minimumScaleFactor(0.5)
            .foregroundStyle(.ryco.foreground)
          UsageNote(fact.detail)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .padding(.ryco.x4)
        .rycoSurface(.ryco.card, border: .ryco.border, radius: .control)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("usage.fact.\(fact.id.rawValue)")
      }
    }
  }

  private func glyph(of kind: UsageWorkFactKind) -> RycoGlyph {
    switch kind {
    case .time: .clock
    case .turns: .activity
    case .chats: .messages
    case .tools: .tool
    case .files: .fileDiff
    }
  }

  private var rhythm: some View {
    UsagePanel(title: work.rhythm.title, glyph: .activity) {
      UsageSwitch(
        work.rhythm.title, choices: work.rhythm.metrics.map { RycoChoice($0.label, value: $0.id) },
        selection: Binding {
          work.rhythm.metric
        } set: {
          core.send(UsageSelectWorkMetricCommand(metric: $0))
        }
      )
      .accessibilityIdentifier("usage.rhythm.metrics")
    } content: {
      UsageHeatmap(rhythm: work.rhythm, days: days)
      Divider().overlay(.ryco.border)
      UsageMetrics(facts: work.rhythm.facts)
    }
  }
}

/// The busiest projects, each against the first.
private struct ProjectBars: View {
  let bars: UsageProjectBars

  var body: some View {
    if bars.rows.isEmpty {
      UsageNote(bars.empty)
    } else {
      VStack(alignment: .leading, spacing: .ryco.x3) {
        ForEach(bars.rows, id: \.id) { project in
          VStack(alignment: .leading, spacing: .ryco.x1) {
            UsageRow(label: project.title, value: project.value, isQuiet: true)
            GeometryReader { bar in
              RoundedRectangle(cornerRadius: 4)
                .fill(Color(usage: project.color))
                .frame(width: max(2, bar.size.width * min(1, max(0, project.share))))
            }
            .frame(height: 10)
            .accessibilityHidden(true)
          }
        }
      }
    }
  }
}

private struct SourceControlPanel: View {
  let sourceControl: UsageSourceControl

  var body: some View {
    UsagePanel(title: sourceControl.title, glyph: .gitPullRequest, isFlush: true) {
      UsageMetrics(facts: sourceControl.facts).padding(.ryco.x4)
      if sourceControl.pullRequests.isEmpty {
        Divider().overlay(.ryco.border)
        UsageNote(sourceControl.empty).padding(.ryco.x5)
      }
      ForEach(sourceControl.pullRequests, id: \.id) { pullRequest in
        Divider().overlay(.ryco.border)
        HStack(spacing: .ryco.x3) {
          RycoGlyphIcon(.gitPullRequest, size: 16).foregroundStyle(.ryco.foregroundMuted)
          VStack(alignment: .leading, spacing: .ryco.x0_5) {
            Text(pullRequest.title)
              .rycoFont(.footnote, .medium)
              .foregroundStyle(.ryco.foreground)
            Text(pullRequest.detail)
              .rycoFont(.micro)
              .foregroundStyle(.ryco.foregroundMuted)
          }
          .lineLimit(2)
          .frame(maxWidth: .infinity, alignment: .leading)
          Text(pullRequest.state)
            .rycoFont(.micro)
            .foregroundStyle(pullRequest.isMerged ? .ryco.success : .ryco.foregroundMuted)
            .padding(.horizontal, .ryco.x1_5)
            .padding(.vertical, .ryco.x0_5)
            .background(.ryco.subtle, in: .ryco(.badge))
            .fixedSize()
        }
        .padding(.ryco.x4)
        .accessibilityElement(children: .combine)
      }
    }
  }
}
