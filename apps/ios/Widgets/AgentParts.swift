import RycoDesign
import RycoGlance
import SwiftUI
import WidgetKit

/// What a task is up to, in the words, marks and colors of the chats list. The words come from the
/// extension's own catalog and not from the app: a push update brings the counts alone.
enum AgentPhase: String {
  case approval, input, plan, running, connecting, failed, done

  init(_ row: AgentActivityState.Row) { self = AgentPhase(rawValue: row.phase) ?? .done }

  var needsYou: Bool { self == .approval || self == .input || self == .plan }
  var isFinished: Bool { self == .failed || self == .done }

  var label: LocalizedStringResource {
    switch self {
    case .approval: "Needs approval"
    case .input: "Needs your answer"
    case .plan: "Plan ready"
    case .running: "Working"
    case .connecting: "Connecting"
    case .failed: "Failed"
    case .done: "Done"
    }
  }

  /// One word, for the Dynamic Island: what the person is asked to do.
  var shortLabel: LocalizedStringResource {
    switch self {
    case .approval: "Approve"
    case .input: "Answer"
    case .plan: "Plan"
    case .running, .connecting: "Working"
    case .failed: "Failed"
    case .done: "Done"
    }
  }

  var symbol: String {
    switch self {
    case .approval: "hand.raised.fill"
    case .input: "questionmark.bubble.fill"
    case .plan: "list.bullet.clipboard.fill"
    case .running, .connecting: "circle.dotted.circle"
    case .failed: "exclamationmark.circle.fill"
    case .done: "checkmark.circle.fill"
    }
  }

  var tint: Color {
    switch self {
    case .approval, .input: .ryco.warning
    case .plan: .ryco.plan
    case .running, .connecting: .ryco.accentStrong
    case .failed: .ryco.dangerForeground
    case .done: .ryco.success
    }
  }
}

extension AgentActivityState {
  /// The task the small views show: what waits for the person, then a failure, then work.
  var lead: Row? {
    let rows = rows ?? []
    return rows.first { AgentPhase($0).needsYou }
      ?? rows.first { AgentPhase($0) == .failed }
      ?? rows.first { !AgentPhase($0).isFinished }
      ?? rows.first
  }

  /// The phase everything together stands for, also from counts alone.
  var leadPhase: AgentPhase {
    if let lead { return AgentPhase(lead) }
    if counts.needsYou > 0 { return .input }
    if counts.failed > 0 { return .failed }
    return counts.running > 0 ? .running : .done
  }

  /// The number beside the mark: what waits, else what runs, else the results.
  var leadCount: Int {
    if counts.needsYou > 0 { return counts.needsYou }
    return counts.running > 0 ? counts.running : counts.failed + counts.done
  }

  /// "1 needs you · 2 running"; the results once nothing runs or waits.
  var headline: String { headlineParts.joined(separator: " · ") }

  /// The most urgent part alone, where there is no room for the rest.
  var shortHeadline: String { headlineParts[0] }

  /// What `shortHeadline` leaves out.
  var headlineRest: String? { headlineParts.count > 1 ? headlineParts[1] : nil }

  private var headlineParts: [String] {
    var parts: [String] = []
    if counts.needsYou > 0 { parts.append(String(localized: "\(counts.needsYou) need you")) }
    if counts.running > 0 { parts.append(String(localized: "\(counts.running) running")) }
    if parts.isEmpty {
      if counts.failed > 0 { parts.append(String(localized: "\(counts.failed) failed")) }
      if counts.done > 0 { parts.append(String(localized: "\(counts.done) done")) }
    }
    return parts.isEmpty ? [String(localized: "All quiet")] : parts
  }

  /// Exactly the chat the view shows, else the chats list.
  var leadURL: URL? { GlanceLink.url(lead?.url) ?? GlanceLink.url(url) }
}

extension AgentActivityState.Row {
  /// The core leaves the title out where iOS never shows previews of Ryco's alerts.
  var name: String { title.isEmpty ? String(localized: "Task") : title }

  /// Where it is from, for a line that has the elapsed time beside it.
  var origin: String { [project, model].compactMap { $0 }.first { !$0.isEmpty } ?? "" }

  var detail: String? {
    let parts = [project, model].compactMap { $0 }.filter { !$0.isEmpty }
    return parts.isEmpty ? nil : parts.joined(separator: " · ")
  }
}

/// A phase's mark. In the tinted and clear looks it takes the accent group instead of its color.
/// It says its phase to VoiceOver; hide it beside the same words.
struct AgentMark: View {
  let phase: AgentPhase
  var stale = false
  var size: CGFloat = 14

  private var isOutdated: Bool { stale && !phase.isFinished }

  var body: some View {
    RycoSymbol(
      isOutdated ? "clock.badge.questionmark" : phase.symbol, size: size, weight: .semibold
    )
    .foregroundStyle(isOutdated ? Color.ryco.foregroundMuted : phase.tint)
    .widgetAccentable()
    .accessibilityLabel(Text(isOutdated ? "Out of date" : phase.label))
  }
}

/// How long a task has been at it, counting on while Ryco sleeps; the time a result came.
struct AgentElapsed: View {
  let row: AgentActivityState.Row
  let stale: Bool

  var body: some View {
    if let since = row.sinceDate {
      if AgentPhase(row).isFinished {
        Text(since, style: .time)
      } else if !stale {
        Text(timerInterval: since...Date.distantFuture, countsDown: false, showsHours: true)
          .monospacedDigit()
      }
    }
  }
}

/// What a task says about itself: its phase, or that nobody knows any more.
struct AgentStatus: View {
  let row: AgentActivityState.Row
  let stale: Bool

  var body: some View {
    let phase = AgentPhase(row)
    let isOutdated = stale && !phase.isFinished
    Text(isOutdated ? "Out of date" : phase.label)
      .foregroundStyle(isOutdated ? Color.ryco.foregroundMuted : phase.tint)
      .lineLimit(1)
  }
}

/// A task on two lines, which opens its own chat. One that waits for the person sits on its color.
struct AgentRow: View {
  let row: AgentActivityState.Row
  let stale: Bool

  var body: some View {
    if let url = GlanceLink.url(row.url) {
      Link(destination: url) { content }
    } else {
      content
    }
  }

  private var content: some View {
    let phase = AgentPhase(row)
    let waits = phase.needsYou && !stale
    return HStack(spacing: 8) {
      AgentMark(phase: phase, stale: stale).accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 0) {
        Text(row.name)
          .rycoFont(size: 13, lineHeight: 16, .medium)
          .foregroundStyle(.ryco.foreground)
          .lineLimit(1)
        if let detail = row.detail {
          Text(detail)
            .rycoFont(size: 11, lineHeight: 13)
            .foregroundStyle(.ryco.foregroundMuted)
            .lineLimit(1)
        }
      }
      .privacySensitive()
      Spacer(minLength: 4)
      VStack(alignment: .trailing, spacing: 0) {
        AgentStatus(row: row, stale: stale)
          .rycoFont(size: 11, lineHeight: 16, .medium)
        AgentElapsed(row: row, stale: stale)
          .rycoFont(size: 11, lineHeight: 13)
          .foregroundStyle(.ryco.foregroundMuted)
          .multilineTextAlignment(.trailing)
          .frame(maxWidth: 64, alignment: .trailing)
      }
      .layoutPriority(1)
    }
    .padding(.vertical, 3)
    .padding(.horizontal, 7)
    .background {
      if waits { RoundedRectangle.ryco(.block).fill(phase.tint.opacity(0.14)) }
    }
    .accessibilityElement(children: .combine)
  }
}

/// The line over every list of tasks.
struct AgentHeadline: View {
  let state: AgentActivityState
  let stale: Bool
  var isShort = false

  var body: some View {
    HStack(spacing: 6) {
      AgentMark(phase: state.leadPhase, stale: stale).accessibilityHidden(true)
      Text(
        stale
          ? String(localized: "Out of date") : isShort ? state.shortHeadline : state.headline
      )
      .rycoFont(size: 13, lineHeight: 16, .bold)
      .foregroundStyle(
        state.counts.needsYou > 0 && !stale ? state.leadPhase.tint : .ryco.foreground
      )
      .lineLimit(1)
    }
  }
}
