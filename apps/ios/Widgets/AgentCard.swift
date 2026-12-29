import ActivityKit
import RycoDesign
import RycoGlance
import SwiftUI
import WidgetKit

/// The Live Activity: the Lock Screen card and the Dynamic Island. Past its stale date, because
/// Ryco sleeps and no push came, unfinished tasks say "Out of date" and never guess. An update
/// from the Hub has counts and no titles.
struct AgentCard: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: AgentActivityAttributes.self) { context in
      AgentCardView(state: context.state, stale: context.isStale)
        .widgetURL(context.state.leadURL)
        .activityBackgroundTint(.ryco.card.opacity(0.9))
        .activitySystemActionForegroundColor(.ryco.foreground)
    } dynamicIsland: { context in
      let state = context.state
      let stale = context.isStale
      let phase = state.leadPhase
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          // The camera parts the line: what needs the person left of it, what runs right.
          AgentHeadline(state: state, stale: stale, isShort: true)
            .minimumScaleFactor(0.8)
            .padding(.leading, 6)
        }
        DynamicIslandExpandedRegion(.trailing) {
          if let rest = state.headlineRest, !stale {
            Text(rest)
              .rycoFont(size: 13, lineHeight: 16, .medium)
              .foregroundStyle(.ryco.foregroundMuted)
              .lineLimit(1)
              .minimumScaleFactor(0.8)
              .padding(.trailing, 6)
          }
        }
        DynamicIslandExpandedRegion(.bottom) {
          VStack(spacing: 1) {
            ForEach(Array((state.rows ?? []).prefix(2).enumerated()), id: \.offset) { _, row in
              AgentRow(row: row, stale: stale)
            }
            if state.rows?.isEmpty ?? true {
              Text("Open Ryco to see the tasks.")
                .rycoFont(size: 13, lineHeight: 16)
                .foregroundStyle(.ryco.foregroundMuted)
            }
          }
          .padding(.top, 4)
        }
      } compactLeading: {
        AgentMark(phase: phase, stale: stale, size: 16)
          .padding(.leading, 2)
          .accessibilityHidden(true)
      } compactTrailing: {
        AgentIslandTrailing(state: state, stale: stale)
      } minimal: {
        AgentMark(phase: phase, stale: stale, size: 16)
      }
      .widgetURL(state.leadURL)
      .keylineTint(phase.tint)
    }
  }
}

/// The word for what the person is asked, else how long the work has run, else how many.
private struct AgentIslandTrailing: View {
  let state: AgentActivityState
  let stale: Bool

  var body: some View {
    let phase = state.leadPhase
    Group {
      if stale {
        RycoSymbol("clock.badge.questionmark", size: 14).foregroundStyle(.ryco.foregroundMuted)
      } else if let lead = state.lead, phase == .running || phase == .connecting {
        AgentElapsed(row: lead, stale: stale)
          .multilineTextAlignment(.trailing)
          .frame(maxWidth: 48, alignment: .trailing)
      } else if state.lead == nil || phase.isFinished {
        Text(state.leadCount, format: .number)
      } else {
        Text(phase.shortLabel)
      }
    }
    .rycoFont(size: 13, .bold)
    .foregroundStyle(phase.tint)
    .lineLimit(1)
    .minimumScaleFactor(0.7)
    .padding(.trailing, 2)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(stale ? String(localized: "Out of date") : state.headline)
  }
}

struct AgentCardView: View {
  let state: AgentActivityState
  let stale: Bool

  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    // The Lock Screen gives a card 160 points: the headline and three tasks, or two in large text.
    let shown = (state.rows ?? []).prefix(textSize > .large ? 2 : 3)
    let hidden = state.counts.total - shown.count
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 8) {
        AgentHeadline(state: state, stale: stale).layoutPriority(1)
        Spacer(minLength: 0)
        if hidden > 0, !shown.isEmpty {
          Text("+\(hidden) more")
            .rycoFont(size: 11, lineHeight: 14)
            .foregroundStyle(.ryco.foregroundMuted)
            .fixedSize()
        }
      }
      .padding(.horizontal, 7)
      ForEach(Array(shown.enumerated()), id: \.offset) { _, row in
        AgentRow(row: row, stale: stale)
      }
      if shown.isEmpty {
        Text("Open Ryco to see the tasks.")
          .rycoFont(size: 13, lineHeight: 16)
          .foregroundStyle(.ryco.foregroundMuted)
          .padding(.horizontal, 7)
      }
    }
    .padding(.vertical, 12)
    .padding(.horizontal, 9)
    // The card cannot grow with the largest text; the app shows the same list at any size.
    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
  }
}
