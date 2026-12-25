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
          AgentHeadline(state: state, stale: stale)
            .padding(.leading, 6)
        }
        DynamicIslandExpandedRegion(.trailing) {
          if let lead = state.lead {
            AgentElapsed(row: lead, stale: stale)
              .rycoFont(size: 13, lineHeight: 16, .medium)
              .foregroundStyle(.ryco.foregroundMuted)
              .multilineTextAlignment(.trailing)
              .frame(maxWidth: 76, alignment: .trailing)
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
  }
}

private struct AgentCardView: View {
  let state: AgentActivityState
  let stale: Bool

  /// The Lock Screen gives a card 160 points: the headline and three tasks.
  private static let maxRows = 3

  var body: some View {
    let shown = (state.rows ?? []).prefix(Self.maxRows)
    let hidden = state.counts.total - shown.count
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 8) {
        AgentHeadline(state: state, stale: stale)
        Spacer(minLength: 0)
        if hidden > 0, !shown.isEmpty {
          Text("+\(hidden) more")
            .rycoFont(size: 11, lineHeight: 14)
            .foregroundStyle(.ryco.foregroundMuted)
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
    .dynamicTypeSize(...DynamicTypeSize.xLarge)
  }
}
