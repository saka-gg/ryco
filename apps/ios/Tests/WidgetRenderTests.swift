import RycoDesign
import RycoGlance
import SwiftUI
import WidgetKit
import XCTest

/// The Live Activity's card and every widget, drawn without WidgetKit and attached to the results:
/// each family, light and dark, at the default and the largest text size. What iOS alone does (its
/// tinted and clear looks, the Dynamic Island) is in the UI tests.
@MainActor final class WidgetRenderTests: XCTestCase {
  // iPhone 17 Pro's sizes, less the margins iOS puts around the content.
  private static let families: [(family: WidgetFamily, size: CGSize, margin: CGFloat)] = [
    (.systemSmall, .init(width: 158, height: 158), 16),
    (.systemMedium, .init(width: 338, height: 158), 16),
    (.systemLarge, .init(width: 338, height: 354), 16),
    (.accessoryCircular, .init(width: 72, height: 72), 0),
    (.accessoryRectangular, .init(width: 172, height: 76), 0),
  ]
  private static let card = CGSize(width: 370, height: 160)

  private let looks: [(name: String, scheme: ColorScheme, text: DynamicTypeSize)] = [
    ("light", .light, .large), ("dark", .dark, .large),
    ("light largest text", .light, .accessibility5), ("dark largest text", .dark, .accessibility5),
  ]

  func testTheTasksWidget() throws {
    for (name, glance) in Samples.tasks {
      try attachFamilies("tasks widget \(name)") {
        AgentWidgetView(glance: glance, renderedFamily: $0)
      }
    }
  }

  func testTheLimitsWidget() throws {
    for (name, glance, configuration) in Samples.limits {
      let entry = UsageEntry(date: .now, glance: glance, configuration: configuration)
      try attachFamilies("limits widget \(name)") {
        UsageWidgetView(entry: entry, renderedFamily: $0)
      }
    }
  }

  /// iOS cuts a card off below 160 points.
  func testTheCardFitsTheLockScreen() throws {
    for look in looks {
      let cards = Samples.tasks.compactMap { name, glance in glance.map { (name, $0) } }
      let sheet = VStack(alignment: .leading, spacing: 14) {
        ForEach(cards, id: \.0) { name, glance in
          Text(name).font(.system(size: 11)).foregroundStyle(.gray)
          AgentCardView(state: glance.state, stale: glance.stale)
            .frame(width: Self.card.width)
            .background(.ryco.card)
            .clipShape(.rect(cornerRadius: 24))
        }
      }
      try attach(sheet, "live activity card \(look.name)", look)
      for (name, glance) in cards {
        let view = AgentCardView(state: glance.state, stale: glance.stale)
          .dynamicTypeSize(look.text)
        let size = UIHostingController(rootView: view).sizeThatFits(
          in: CGSize(width: Self.card.width, height: .greatestFiniteMagnitude))
        XCTAssertLessThanOrEqual(size.height, Self.card.height, "\(name), \(look.name)")
      }
    }
  }

  private func attachFamilies(
    _ name: String, @ViewBuilder content: @escaping (WidgetFamily) -> some View
  ) throws {
    for look in looks {
      for (family, size, margin) in Self.families {
        let needed = UIHostingController(
          rootView: content(family).dynamicTypeSize(look.text)
        ).sizeThatFits(in: CGSize(width: size.width - 2 * margin, height: 0))
        XCTAssertGreaterThan(needed.height, 10, "\(name) \(look.name), \(family) is blank.")
        XCTAssertLessThanOrEqual(
          needed.height, size.height - 2 * margin, "\(name) \(look.name), \(family) is cut off.")
      }
      let sheet = VStack(alignment: .leading, spacing: 14) {
        ForEach(Self.families, id: \.family) { family, size, margin in
          content(family)
            .padding(margin)
            .frame(width: size.width, height: size.height)
            .background(margin > 0 ? AnyShapeStyle(.ryco.card) : AnyShapeStyle(.clear))
            .clipShape(.rect(cornerRadius: margin > 0 ? 24 : 0))
        }
      }
      try attach(sheet, "\(name) \(look.name)", look)
    }
  }

  private func attach(
    _ view: some View, _ name: String,
    _ look: (name: String, scheme: ColorScheme, text: DynamicTypeSize)
  ) throws {
    let sheet = view.padding(20)
      .background(look.scheme == .dark ? Color(white: 0.25) : Color(white: 0.8))
      .environment(\.colorScheme, look.scheme)
      .dynamicTypeSize(look.text)
    // A hosted view and not an ImageRenderer, which leaves gauges and dynamic colors out.
    let host = UIHostingController(rootView: sheet)
    host.overrideUserInterfaceStyle = look.scheme == .dark ? .dark : .light
    host.safeAreaRegions = []
    let window = UIWindow(
      frame: CGRect(
        origin: .zero,
        size: host.sizeThatFits(in: CGSize(width: 420, height: CGFloat.greatestFiniteMagnitude))))
    window.rootViewController = host
    window.isHidden = false
    host.view.layoutIfNeeded()
    RunLoop.current.run(until: .now.addingTimeInterval(0.1))
    let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
      host.view.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
    }
    window.isHidden = true
    let attachment = XCTAttachment(image: image)
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
  }
}

@MainActor private enum Samples {
  private static func row(
    _ title: String, _ phase: AgentPhase, ago: Double, project: String? = "ryco",
    model: String? = "Opus 5.6"
  ) -> AgentActivityState.Row {
    .init(
      title: title, project: project, model: model, phase: phase.rawValue,
      since: (Date.now.timeIntervalSince1970 - ago) * 1000, url: "threads/a/b")
  }

  private static func state(
    _ counts: AgentActivityState.Counts, _ rows: [AgentActivityState.Row]?
  ) -> AgentActivityState {
    .init(counts: counts, rows: rows, url: "", updatedAt: Date.now.timeIntervalSince1970 * 1000)
  }

  private static let busy = state(
    .init(running: 4, needsYou: 2, failed: 0, done: 1),
    [
      row("Release the phone app to everybody who waits…", .approval, ago: 35),
      row("Which database?", .input, ago: 700, project: "from Port the settings page to the ph…"),
      row("Fix the login race", .done, ago: 300),
      row("Migrate the queue", .running, ago: 4_200, project: "a-very-long-project-nam…"),
      row("Tidy the docs", .connecting, ago: 5, model: nil),
    ])

  static let tasks: [(String, AgentGlance?)] = [
    ("busy", .init(state: busy, stale: false)),
    ("out of date", .init(state: busy, stale: true)),
    (
      "one runs",
      .init(
        state: state(
          .init(running: 1, needsYou: 0, failed: 0, done: 0),
          [row("Migrate the queue", .running, ago: 95)]), stale: false)
    ),
    (
      "without names",
      .init(
        state: state(
          .init(running: 1, needsYou: 1, failed: 0, done: 0),
          [
            row("", .plan, ago: 35, project: nil, model: nil),
            row("", .running, ago: 35, project: nil, model: nil),
          ]), stale: false)
    ),
    (
      "results",
      .init(
        state: state(
          .init(running: 0, needsYou: 0, failed: 1, done: 1),
          [row("Run the slow tests", .failed, ago: 60), row("Tidy the docs", .done, ago: 300)]),
        stale: false)
    ),
    (
      "counts from a push",
      .init(state: state(.init(running: 2, needsYou: 1, failed: 0, done: 0), nil), stale: false)
    ),
    (
      "quiet",
      .init(state: state(.init(running: 0, needsYou: 0, failed: 0, done: 0), []), stale: false)
    ),
    ("empty", nil),
  ]

  private static func limits(_ rows: [(String, String, Int)], account: String? = nil)
    -> UsageGlance.Rows
  {
    .init(
      rows: rows.map {
        .init(account: account, label: $0.0, kind: $0.1, remaining: $0.2, resetsAt: nil)
      })
  }

  private static func provider(
    _ id: String, _ name: String, _ rows: [(String, String, Int)], isFresh: Bool = true
  ) -> UsageGlance.Provider {
    .init(
      provider: id, name: name, fresh: isFresh, pooled: limits(rows),
      accounts: limits(rows, account: "Work account"))
  }

  private static func glance(_ providers: [UsageGlance.Provider]) -> UsageGlance {
    .init(
      url: "usage?tab=limits", observedAt: Date.now.timeIntervalSince1970 * 1000,
      providers: providers)
  }

  static var limits: [(String, UsageGlance?, UsageWidgetIntent)] {
    let claude = provider(
      "claude", "Claude",
      [("5h", "session", 8), ("Weekly · Opus", "weekly", 22), ("Weekly", "weekly", 64)])
    let codex = provider("codex", "Codex", [("5h", "session", 100), ("Weekly", "weekly", 0)])
    var byAccount = UsageWidgetIntent()
    byAccount.showsAccounts = true
    var claudeOnly = UsageWidgetIntent()
    claudeOnly.provider = .claude
    return [
      ("two", glance([claude, codex]), UsageWidgetIntent()),
      ("accounts", glance([claude, codex]), byAccount),
      ("one", glance([claude]), claudeOnly),
      (
        "too old", glance([provider("claude", "Claude", [], isFresh: false), codex]),
        UsageWidgetIntent()
      ),
      ("nothing reported", glance([]), UsageWidgetIntent()),
      ("empty", nil, UsageWidgetIntent()),
    ]
  }
}
