import RycoDesign
import RycoGlance
import SwiftUI
import WidgetKit

/// The tasks that run and those that wait for the person, on the Home and the Lock Screen.
struct AgentWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: GlanceKind.agents, provider: AgentTimeline()) { entry in
      AgentWidgetView(glance: entry.glance)
    }
    .configurationDisplayName("Tasks")
    .description("What your agents work on, and what needs you.")
    .supportedFamilies([
      .systemSmall, .systemMedium, .systemLarge, .accessoryCircular, .accessoryRectangular,
      .accessoryInline,
    ])
  }
}

struct AgentEntry: TimelineEntry {
  let date: Date
  /// Nil when the app wrote nothing: signed out, or not opened since the widget was added.
  let glance: AgentGlance?
}

struct AgentTimeline: TimelineProvider {
  func placeholder(in context: Context) -> AgentEntry {
    AgentEntry(date: .now, glance: .sample)
  }

  func getSnapshot(in context: Context, completion: @escaping (AgentEntry) -> Void) {
    completion(
      Self.entries().first ?? AgentEntry(date: .now, glance: context.isPreview ? .sample : nil))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<AgentEntry>) -> Void) {
    let entries = Self.entries()
    // The app asks for a new timeline when it writes one.
    completion(
      Timeline(
        entries: entries.isEmpty ? [AgentEntry(date: .now, glance: nil)] : entries, policy: .never))
  }

  private static func entries() -> [AgentEntry] {
    (GlanceStore.fromMainBundle()?
      .timeline(AgentGlance.self, kind: GlanceKind.agents, now: .now) ?? [])
      .map { AgentEntry(date: $0.date, glance: $0.content) }
  }
}

extension AgentGlance {
  /// What the widget gallery shows.
  static var sample: AgentGlance {
    func row(_ title: String, _ project: String, _ model: String, _ phase: String, _ ago: Double)
      -> AgentActivityState.Row
    {
      .init(
        title: title, project: project, model: model, phase: phase,
        since: (Date.now.timeIntervalSince1970 - ago) * 1000, url: "")
    }
    return AgentGlance(
      state: AgentActivityState(
        counts: .init(running: 2, needsYou: 1, failed: 0, done: 0),
        rows: [
          row(String(localized: "Fix the login race"), "web", "Opus", "approval", 95),
          row(String(localized: "Migrate the queue"), "server", "GPT", "running", 640),
          row(String(localized: "Tidy the docs"), "docs", "Sonnet", "running", 60),
        ],
        url: "", updatedAt: Date.now.timeIntervalSince1970 * 1000),
      stale: false)
  }
}

struct AgentWidgetView: View {
  let glance: AgentGlance?
  /// Instead of the one iOS shows it in, which only WidgetKit can set. For `WidgetRenderTests`.
  var renderedFamily: WidgetFamily?

  @Environment(\.widgetFamily) private var systemFamily

  private var family: WidgetFamily { renderedFamily ?? systemFamily }

  var body: some View {
    Group {
      if let glance {
        content(glance.state, stale: glance.stale)
      } else {
        WidgetEmpty(
          symbol: AgentPhase.running.symbol, title: "Tasks", detail: "Open Ryco to see the tasks.",
          family: family)
      }
    }
    .widgetURL(glance?.state.leadURL)
    .containerBackground(.ryco.card, for: .widget)
  }

  @ViewBuilder private func content(_ state: AgentActivityState, stale: Bool) -> some View {
    switch family {
    case .accessoryInline:
      Label(
        stale ? String(localized: "Out of date") : state.headline,
        systemImage: stale ? "clock.badge.questionmark" : state.leadPhase.symbol)
    case .accessoryCircular:
      AgentCircle(state: state, stale: stale)
    case .accessoryRectangular:
      AgentRectangle(state: state, stale: stale)
    case .systemMedium:
      AgentList(state: state, stale: stale, limit: 2)
    case .systemLarge:
      AgentList(state: state, stale: stale, limit: 5)
    default:
      AgentSmall(state: state, stale: stale)
    }
  }
}

/// One chat, large: the one that waits for the person, else the leading work.
private struct AgentSmall: View {
  let state: AgentActivityState
  let stale: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 3) {
      AgentHeadline(state: state, stale: stale, isShort: true).minimumScaleFactor(0.8)
      Spacer(minLength: 0)
      if let lead = state.lead {
        Text(lead.name)
          .rycoFont(size: 15, lineHeight: 19, .bold)
          .foregroundStyle(.ryco.foreground)
          .lineLimit(3)
          .privacySensitive()
        // The status has a line of its own: "Needs your answer" fills it.
        HStack(spacing: 4) {
          Text(lead.origin).lineLimit(1).privacySensitive()
          Spacer(minLength: 2)
          AgentElapsed(row: lead, stale: stale)
            .multilineTextAlignment(.trailing)
            .frame(maxWidth: 42, alignment: .trailing)
            .layoutPriority(1)
        }
        .rycoFont(size: 11, lineHeight: 14)
        .foregroundStyle(.ryco.foregroundMuted)
        AgentStatus(row: lead, stale: stale)
          .rycoFont(size: 11, lineHeight: 14, .medium)
      } else {
        AgentQuiet(state: state)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
  }
}

private struct AgentList: View {
  let state: AgentActivityState
  let stale: Bool
  let limit: Int

  var body: some View {
    let rows = (state.rows ?? []).prefix(limit)
    let hidden = state.counts.total - rows.count
    VStack(alignment: .leading, spacing: 5) {
      HStack(spacing: 8) {
        AgentHeadline(state: state, stale: stale).layoutPriority(1)
        Spacer(minLength: 0)
        if hidden > 0, !rows.isEmpty {
          Text("+\(hidden) more")
            .rycoFont(size: 11, lineHeight: 14)
            .foregroundStyle(.ryco.foregroundMuted)
            .fixedSize()
        }
      }
      .padding(.horizontal, 7)
      if rows.isEmpty {
        Spacer(minLength: 0)
        AgentQuiet(state: state).padding(.horizontal, 7)
      } else {
        ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
          AgentRow(row: row, stale: stale)
        }
        Spacer(minLength: 0)
      }
    }
    .padding(.horizontal, -7)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .dynamicTypeSize(...DynamicTypeSize.xLarge)
  }
}

/// Nothing to list: nothing runs, or the update had counts alone.
private struct AgentQuiet: View {
  let state: AgentActivityState

  var body: some View {
    Text(state.counts.total == 0 ? "Nothing runs right now." : "Open Ryco to see the tasks.")
      .rycoFont(size: 13, lineHeight: 17)
      .foregroundStyle(.ryco.foregroundMuted)
  }
}

private struct AgentCircle: View {
  let state: AgentActivityState
  let stale: Bool

  var body: some View {
    ZStack {
      AccessoryWidgetBackground()
      VStack(spacing: 1) {
        AgentMark(phase: state.leadPhase, stale: stale, size: 15)
        Text(state.leadCount, format: .number)
          .font(.system(.title3, design: .rounded, weight: .semibold))
          .minimumScaleFactor(0.6)
          .opacity(stale ? 0.5 : 1)
      }
    }
    .dynamicTypeSize(...DynamicTypeSize.xLarge)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(stale ? String(localized: "Out of date") : state.headline)
  }
}

private struct AgentRectangle: View {
  let state: AgentActivityState
  let stale: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 1) {
      HStack(spacing: 4) {
        AgentMark(phase: state.leadPhase, stale: stale, size: 13).accessibilityHidden(true)
        Text(stale ? String(localized: "Out of date") : state.headline)
          .font(.headline)
          .minimumScaleFactor(0.7)
      }
      if let lead = state.lead {
        Text(lead.name).font(.subheadline).privacySensitive()
        HStack(spacing: 4) {
          AgentStatus(row: lead, stale: stale)
          AgentElapsed(row: lead, stale: stale)
        }
        .font(.caption)
        .foregroundStyle(.secondary)
      }
    }
    .lineLimit(1)
    .frame(maxWidth: .infinity, alignment: .leading)
    .dynamicTypeSize(...DynamicTypeSize.xLarge)
  }
}

/// Before the app wrote anything, and after a sign-out.
struct WidgetEmpty: View {
  let symbol: String
  let title: LocalizedStringKey
  let detail: LocalizedStringKey
  let family: WidgetFamily

  var body: some View {
    switch family {
    case .accessoryInline:
      Label("Open Ryco", systemImage: symbol)
    case .accessoryCircular:
      ZStack {
        AccessoryWidgetBackground()
        RycoSymbol(symbol, size: 20)
      }
      .accessibilityElement()
      .accessibilityLabel(Text("Open Ryco"))
    case .accessoryRectangular:
      VStack(alignment: .leading, spacing: 2) {
        Label(title, systemImage: symbol).font(.headline)
        Text(detail).font(.caption)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .dynamicTypeSize(...DynamicTypeSize.xLarge)
    default:
      VStack(alignment: .leading, spacing: 3) {
        RycoSymbol(symbol, size: 22)
          .foregroundStyle(.ryco.foregroundMuted)
          .widgetAccentable()
        Spacer(minLength: 0)
        Text(title).rycoFont(size: 15, lineHeight: 19, .bold).foregroundStyle(.ryco.foreground)
        Text(detail).rycoFont(size: 12, lineHeight: 16).foregroundStyle(.ryco.foregroundMuted)
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }
  }
}
