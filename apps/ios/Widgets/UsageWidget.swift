import AppIntents
import RycoDesign
import RycoGlance
import SwiftUI
import WidgetKit

/// How much of each subscription's limits is left.
struct UsageWidget: Widget {
  var body: some WidgetConfiguration {
    AppIntentConfiguration(
      kind: GlanceKind.usage, intent: UsageWidgetIntent.self, provider: UsageTimeline()
    ) { entry in
      UsageWidgetView(entry: entry)
    }
    .configurationDisplayName("Limits")
    .description("How much of your subscriptions is left.")
    .supportedFamilies([
      .systemSmall, .systemMedium, .systemLarge, .accessoryCircular, .accessoryRectangular,
    ])
  }
}

enum UsageProviderChoice: String, AppEnum {
  case all, claude, codex

  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Subscription"
  static let caseDisplayRepresentations: [UsageProviderChoice: DisplayRepresentation] = [
    .all: "All", .claude: "Claude", .codex: "Codex",
  ]
}

struct UsageWidgetIntent: WidgetConfigurationIntent {
  static let title: LocalizedStringResource = "Limits"
  static let description = IntentDescription("How much of your subscriptions is left.")

  @Parameter(title: "Subscription", default: .all)
  var provider: UsageProviderChoice

  @Parameter(title: "Each account on its own", default: false)
  var showsAccounts: Bool
}

struct UsageEntry: TimelineEntry {
  let date: Date
  /// Nil when the app wrote nothing.
  let glance: UsageGlance?
  let configuration: UsageWidgetIntent

  var providers: [UsageGlance.Provider] {
    (glance?.providers ?? []).filter {
      configuration.provider == .all || $0.provider == configuration.provider.rawValue
    }
  }

  func rows(_ provider: UsageGlance.Provider) -> UsageGlance.Rows {
    provider.fresh
      ? (configuration.showsAccounts ? provider.accounts : provider.pooled) : .init(rows: [])
  }

  /// The one closest to its limit, for the smallest views.
  var tightest: (provider: UsageGlance.Provider, row: UsageGlance.Row)? {
    providers
      .compactMap { provider in rows(provider).rows.first.map { (provider, $0) } }
      .min { $0.1.remaining < $1.1.remaining }
  }
}

struct UsageTimeline: AppIntentTimelineProvider {
  func placeholder(in context: Context) -> UsageEntry {
    UsageEntry(date: .now, glance: .sample, configuration: UsageWidgetIntent())
  }

  func snapshot(for configuration: UsageWidgetIntent, in context: Context) async -> UsageEntry {
    entries(configuration).first
      ?? UsageEntry(
        date: .now, glance: context.isPreview ? .sample : nil, configuration: configuration)
  }

  func timeline(
    for configuration: UsageWidgetIntent, in context: Context
  ) async -> Timeline<UsageEntry> {
    let entries = entries(configuration)
    return Timeline(
      entries: entries.isEmpty
        ? [UsageEntry(date: .now, glance: nil, configuration: configuration)] : entries,
      policy: .never)
  }

  private func entries(_ configuration: UsageWidgetIntent) -> [UsageEntry] {
    (GlanceStore.fromMainBundle()?
      .timeline(UsageGlance.self, kind: GlanceKind.usage, now: .now) ?? [])
      .map { UsageEntry(date: $0.date, glance: $0.content, configuration: configuration) }
  }
}

extension UsageGlance {
  static var sample: UsageGlance {
    func rows(_ session: Int, _ weekly: Int) -> Rows {
      Rows(rows: [
        Row(account: nil, label: "5h", kind: "session", remaining: session, resetsAt: nil),
        Row(account: nil, label: "Weekly", kind: "weekly", remaining: weekly, resetsAt: nil),
      ])
    }
    return UsageGlance(
      url: "", observedAt: Date.now.timeIntervalSince1970 * 1000,
      providers: [
        Provider(
          provider: "claude", name: "Claude", fresh: true, pooled: rows(64, 81),
          accounts: rows(64, 81)),
        Provider(
          provider: "codex", name: "Codex", fresh: true, pooled: rows(22, 70),
          accounts: rows(22, 70)),
      ])
  }
}

struct UsageWidgetView: View {
  let entry: UsageEntry
  /// As in `AgentWidgetView`.
  var renderedFamily: WidgetFamily?

  @Environment(\.widgetFamily) private var systemFamily

  private var family: WidgetFamily { renderedFamily ?? systemFamily }

  var body: some View {
    content
      .widgetURL(GlanceLink.url(entry.glance?.url))
      .containerBackground(.ryco.card, for: .widget)
  }

  @ViewBuilder private var content: some View {
    if entry.providers.isEmpty {
      WidgetEmpty(
        symbol: "gauge.with.dots.needle.50percent", title: "Limits",
        detail: entry.glance == nil
          ? "Open Ryco to see your limits." : "No subscription limits yet.",
        family: family)
    } else {
      switch family {
      case .accessoryCircular: UsageCircle(tightest: entry.tightest)
      case .accessoryRectangular: UsageRectangle(entry: entry)
      case .systemSmall: list(providers: 2, rows: entry.providers.count == 1 ? 3 : 1)
      case .systemMedium: columns(rows: 2)
      default: list(providers: 3, rows: entry.providers.count == 1 ? 6 : 3)
      }
    }
  }

  private func list(providers: Int, rows: Int) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      ForEach(entry.providers.prefix(providers), id: \.provider) { provider in
        UsageColumn(
          provider: provider,
          rows: rows == 1 ? tightest(provider) : entry.rows(provider).first(rows))
      }
      Spacer(minLength: 0)
      if family != .systemSmall { footer }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .dynamicTypeSize(...DynamicTypeSize.xLarge)
  }

  private func tightest(_ provider: UsageGlance.Provider) -> [UsageGlance.Row] {
    Array(entry.rows(provider).rows.prefix(1))
  }

  private func columns(rows: Int) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(alignment: .top, spacing: 18) {
        ForEach(entry.providers.prefix(2), id: \.provider) { provider in
          UsageColumn(provider: provider, rows: entry.rows(provider).first(rows))
        }
      }
      Spacer(minLength: 0)
      footer
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .dynamicTypeSize(...DynamicTypeSize.xLarge)
  }

  @ViewBuilder private var footer: some View {
    if let observedAt = entry.glance?.observedAt, observedAt > 0 {
      Text("As of \(Date(timeIntervalSince1970: observedAt / 1000), style: .time)")
        .rycoFont(size: 11, lineHeight: 14)
        .foregroundStyle(.ryco.foregroundMuted)
        .lineLimit(1)
    }
  }
}

extension UsageGlance.Row {
  /// "5h", "Weekly · Opus" or "5h · Work": the window first, as a long account gets cut off.
  var title: String {
    let name = label.components(separatedBy: " · ").map(Self.translated).joined(separator: " · ")
    return account.map { "\(name) · \(Self.translated($0))" } ?? name
  }

  /// The words the limits come with; every other one is somebody's name.
  private static func translated(_ word: String) -> String {
    switch word {
    case "Short window": return String(localized: "Short window")
    case "Cloud session credits": return String(localized: "Cloud session credits")
    case "Weekly": return String(localized: "Weekly")
    case "Monthly": return String(localized: "Monthly")
    case "Window": return String(localized: "Window")
    case "Pooled": return String(localized: "Pooled")
    default:
      guard let match = word.wholeMatch(of: /Account (\d+)/), let number = Int(match.1) else {
        return word
      }
      return String(localized: "Account \(number)")
    }
  }

  /// The thresholds of the Limits screen.
  var tint: Color {
    if remaining <= 10 { return .ryco.dangerForeground }
    return remaining <= 25 ? .ryco.warning : .ryco.success
  }
}

/// A subscription and its windows.
private struct UsageColumn: View {
  let provider: UsageGlance.Provider
  let rows: [UsageGlance.Row]

  var body: some View {
    VStack(alignment: .leading, spacing: 5) {
      Text(provider.name)
        .rycoFont(size: 14, lineHeight: 18, .bold)
        .foregroundStyle(.ryco.foreground)
        .lineLimit(1)
      if rows.isEmpty {
        Text(provider.fresh ? "No limit reported" : "Tap to refresh")
          .rycoFont(size: 12, lineHeight: 16)
          .foregroundStyle(.ryco.foregroundMuted)
      }
      ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
        VStack(spacing: 4) {
          HStack(spacing: 4) {
            Text(row.title)
              .foregroundStyle(.ryco.foregroundMuted)
              .privacySensitive(row.account != nil)
            Spacer(minLength: 2)
            Text("\(row.remaining)% left")
              .foregroundStyle(row.remaining <= 25 ? row.tint : .ryco.foreground)
              .layoutPriority(1)
          }
          .rycoFont(size: 12, lineHeight: 15, .medium)
          .lineLimit(1)
          UsageBar(row: row)
        }
        .accessibilityElement(children: .combine)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// What is left of one window. The track stays visible where iOS takes the colors away.
private struct UsageBar: View {
  let row: UsageGlance.Row

  var body: some View {
    GeometryReader { box in
      ZStack(alignment: .leading) {
        Capsule().fill(.primary.opacity(0.12))
        Capsule()
          .fill(row.tint)
          .frame(width: max(5, box.size.width * CGFloat(row.remaining) / 100))
          .opacity(row.remaining == 0 ? 0 : 1)
          .widgetAccentable()
      }
    }
    .frame(height: 5)
    .accessibilityHidden(true)
  }
}

private struct UsageCircle: View {
  let tightest: (provider: UsageGlance.Provider, row: UsageGlance.Row)?

  var body: some View {
    if let tightest {
      Gauge(value: Double(tightest.row.remaining), in: 0...100) {
        // The system's size runs into the ring.
        Text(tightest.provider.name).font(.system(size: 8, weight: .medium))
      } currentValueLabel: {
        Text(tightest.row.remaining, format: .number)
      }
      .gaugeStyle(.accessoryCircular)
      .widgetAccentable()
      .accessibilityLabel(
        Text("\(tightest.provider.name), \(tightest.row.title), \(tightest.row.remaining)% left"))
    } else {
      ZStack {
        AccessoryWidgetBackground()
        RycoSymbol("arrow.clockwise", size: 18)
      }
      .accessibilityElement()
      .accessibilityLabel(Text("Tap to refresh"))
    }
  }
}

private struct UsageRectangle: View {
  let entry: UsageEntry

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      ForEach(entry.providers.prefix(2), id: \.provider) { provider in
        let row = entry.rows(provider).rows.first
        VStack(alignment: .leading, spacing: 2) {
          HStack(spacing: 4) {
            Text(row.map { "\(provider.name) · \($0.title)" } ?? provider.name)
              .privacySensitive(row?.account != nil)
            Spacer(minLength: 2)
            if let row {
              Text(verbatim: "\(row.remaining)%")
                .layoutPriority(1)
                .accessibilityLabel(Text("\(row.remaining)% left"))
            } else {
              Text("Tap to refresh").layoutPriority(1)
            }
          }
          .font(.caption.weight(.semibold))
          .lineLimit(1)
          if let row { UsageBar(row: row) }
        }
        .accessibilityElement(children: .combine)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .dynamicTypeSize(...DynamicTypeSize.xLarge)
  }
}
