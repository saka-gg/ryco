import CoreImage
import AppKit
import SwiftUI
import Testing

@testable import RycoDesign

@Suite struct HighlightTests {
  private func parts(_ query: String, _ text: String) -> [String] {
    RycoHighlight.ranges(of: query, in: text).map { String(text[$0]) }
  }

  @Test func findsEveryWord() {
    #expect(parts("log fix", "Fix the login log") == ["Fix", "log", "log"])
    #expect(parts("  ", "text") == [])
    #expect(parts("none", "text") == [])
    #expect(parts("a", "") == [])
  }

  @Test func mergesOverlaps() {
    #expect(parts("abc bcd", "xabcdx") == ["abcd"])
    #expect(parts("ab c", "abc") == ["abc"])
    #expect(parts("a a", "aa") == ["aa"])
  }
}

@Suite struct ProjectBadgeTests {
  @Test func takesTheFirstLetterOrDigit() {
    #expect(RycoProjectBadge.initial(of: "web-app") == "W")
    #expect(RycoProjectBadge.initial(of: "  .dotfiles") == "D")
    #expect(RycoProjectBadge.initial(of: "2fa") == "2")
    #expect(RycoProjectBadge.initial(of: "über") == "Ü")
    #expect(RycoProjectBadge.initial(of: "---") == "#")
  }

  /// Values computed with the old app's `projectBadgeColor`, so projects keep their color.
  @Test(arguments: [
    ("project-a", 6),
    ("ryco", 0),
    ("über", 0),
    ("", 1),
    ("🦊 fox", 6),
    ("0b9c6f0e-1f0a-4b7e-9d53-6c1d2a4f8e77", 3),
  ])
  func keepsTheOldAppsColor(key: String, index: Int) {
    #expect(RycoProjectBadge.palette.count == 10)
    #expect(RycoProjectBadge.colorIndex(for: key) == index)
  }
}

@Suite struct MenuTests {
  private let actions = [
    RycoMenuAction(
      id: "claude", title: "Claude",
      children: [
        RycoMenuAction(id: "opus", title: "Opus"),
        RycoMenuAction(
          id: "legacy", title: "Legacy", isDisabled: true,
          children: [RycoMenuAction(id: "old", title: "Old Opus", subtitle: "Retired")]),
        RycoMenuAction(id: "secret", title: "Opus secret", isHidden: true),
      ]),
    RycoMenuAction(id: "heading", title: "Opus and others", role: .heading),
    RycoMenuAction(id: "settings", title: "Settings", startsGroup: true),
  ]

  @Test func splitsIntoSections() {
    let sections = RycoMenuSection.split(
      actions + [RycoMenuAction(id: "hidden", title: "Hidden", isHidden: true, startsGroup: true)])
    #expect(sections.map(\.heading) == [nil, "Opus and others", nil])
    #expect(sections.map { $0.actions.map(\.id) } == [["claude"], [], ["settings"]])
  }

  @Test func resolvesTheOpenSubmenu() {
    #expect(RycoMenuLevel.parent(in: actions, path: []) == nil)
    #expect(RycoMenuLevel.parent(in: actions, path: ["claude", "legacy"])?.id == "legacy")
    #expect(RycoMenuLevel.parent(in: actions, path: ["claude", "gone"]) == nil)
  }

  @Test func listsALevel() {
    let claude = RycoMenuLevel.parent(in: actions, path: ["claude"])
    #expect(
      RycoMenuLevel.actions(in: actions, parent: claude, query: " ").map(\.id)
        == ["opus", "legacy"])
  }

  @Test func searchesEveryLevel() {
    let found = RycoMenuLevel.actions(in: actions, parent: nil, query: "OPUS")
    #expect(found.map(\.id) == ["opus", "old"])
    #expect(found.map(\.subtitle) == ["Claude", "Retired"])
    #expect(found.map(\.isDisabled) == [false, true])
  }
}

@Suite struct MachineTests {
  @Test(arguments: RycoMachineKind.allCases)
  func drawsEveryKind(kind: RycoMachineKind) {
    #expect(NSImage(systemSymbolName: kind.systemImage, accessibilityDescription: nil) != nil)
  }

  @Test func namesOneMachineWhereItMust() {
    func machine(_ id: String, _ tone: RycoMachineTone) -> RycoMachine {
      RycoMachine(id: id, name: id, kind: .laptop, kindName: "", tone: tone, state: "")
    }
    let machines = [machine("a", .offline), machine("b", .connected)]
    func shown(_ machines: [RycoMachine], _ selection: String?, allowsAll: Bool) -> String? {
      RycoMachinePicker.shown(of: machines, selection: selection, allowsAll: allowsAll)?.id
    }
    #expect(shown(machines, "a", allowsAll: true) == "a")
    #expect(shown(machines, "gone", allowsAll: true) == nil)
    #expect(shown(machines, nil, allowsAll: false) == "b")
    #expect(shown([machines[0]], nil, allowsAll: true) == "a")
    #expect(shown([], nil, allowsAll: false) == nil)
  }
}

@Test func toastsLeaveOnADragOrAFling() {
  func leaves(_ translation: CGFloat, _ velocity: CGFloat) -> Bool {
    RycoToast.shouldDismiss(translation: translation, velocity: velocity, width: 200)
  }
  #expect(leaves(51, 0))
  #expect(leaves(-51, 0))
  #expect(!leaves(50, 0))
  #expect(leaves(10, 900))
  #expect(!leaves(10, -900))
}

@Suite struct AssetTests {
  @Test func shipsEveryMark() {
    let names =
      RycoGlyph.allCases.map { "Glyph/\($0.rawValue)" }
      + RycoLineGlyph.allCases.map { "Line/\($0.rawValue)" }
      + RycoProviderIcon.Provider.allCases.map { "Provider/\($0.rawValue)" }
      + RycoSourceControlIcon.Forge.allCases.map { "SourceControl/\($0.rawValue)" }
      + ["Provider/unknown"]
    for name in names {
      #expect(RycoFonts.bundle.image(forResource: name) != nil, "\(name)")
    }
  }
}

@Suite struct FloatingStatusTests {
  @Test(arguments: [
    (-3, "0s"), (42.9, "42s"), (60, "1:00"), (187, "3:07"), (3729, "1:02:09"),
  ])
  func tellsHowLongATurnRuns(seconds: TimeInterval, text: String) {
    #expect(RycoFloatingStatus.elapsed(seconds) == text)
  }
}

/// The code is read back as another phone would.
@MainActor @Suite struct QRCodeTests {
  @Test func scansAsItsText() throws {
    let text = "https://ryco.example/pair?host=http%3A%2F%2F192.168.1.20%3A44342#token=ABCDEFGHJKLM"
    let renderer = ImageRenderer(content: RycoQRCode(text))
    renderer.scale = 3
    let image = CIImage(cgImage: try #require(renderer.cgImage))
    let detector = try #require(CIDetector(ofType: CIDetectorTypeQRCode, context: nil))
    let found = detector.features(in: image).compactMap { ($0 as? CIQRCodeFeature)?.messageString }
    #expect(found == [text])
  }
}

@Suite struct SVGPathTests {
  @Test func readsAbsoluteCommands() throws {
    let path = try #require(Path(svg: "M10 20L30 20C40,20 40,60 30 60Z"))
    #expect(path.boundingRect.minX == 10)
    #expect(path.boundingRect.maxY == 60)
    #expect(path.contains(CGPoint(x: 25, y: 30)))
  }

  @Test(arguments: ["", "L", "M10", "M10 20 Q1 2 3 4", "m10 20l5 5"])
  func refusesWhatItCannotDraw(data: String) {
    #expect(Path(svg: data) == nil)
  }
}

/// How large a control looks may change with the text; how large it is to a finger may not go
/// below 44 pt.
@MainActor @Suite struct TouchTargetTests {
  nonisolated static let sizes = DynamicTypeSize.allCases

  private func size(_ view: some View, _ typeSize: DynamicTypeSize) -> CGSize {
    NSHostingView(rootView: view.rycoRoot().dynamicTypeSize(typeSize)).fittingSize
  }

  private func touches(_ size: CGSize, _ shape: some Shape) -> CGRect {
    RycoTouchShape(shape).path(in: CGRect(origin: .zero, size: size)).boundingRect
  }

  @Test func growsOnlyWhatIsTooSmall() {
    #expect(
      touches(CGSize(width: 100, height: 38), .rect) == CGRect(x: 0, y: -3, width: 100, height: 44))
    #expect(
      touches(CGSize(width: 30, height: 60), .rect) == CGRect(x: -7, y: 0, width: 44, height: 60))
    #expect(
      touches(CGSize(width: 90, height: 50), .capsule) == CGRect(x: 0, y: 0, width: 90, height: 50))
  }

  @Test(arguments: sizes) func holdsForEveryTextSize(typeSize: DynamicTypeSize) {
    for size in [
      size(Button("Go") {}.buttonStyle(.rycoPrimary), typeSize),
      size(Button("Go") {}.buttonStyle(.rycoPrimary(.compact)), typeSize),
      size(Button("Go") {}.buttonStyle(.rycoRowAction), typeSize),
      size(Button("Go") {}.buttonStyle(.rycoNotice()), typeSize),
    ] {
      let area = touches(size, .capsule)
      #expect(area.width >= 44 && area.height >= 44, "\(size)")
      // Around the middle, so it reaches as far above the button as below it.
      #expect(abs(area.midY - size.height / 2) < 0.01)
    }
    #expect(size(Button("Go") {}.buttonStyle(.rycoPrimary(.large)), typeSize).height >= 54)
    // A navigation bar cuts what reaches out of its items.
    #expect(
      size(
        RycoTitlePill("Title", subtitle: "Machine", projectName: "P", projectID: "p"), typeSize
      ).height == 44)
    #expect(size(Button("Go") {}.buttonStyle(.rycoQuiet), typeSize).height >= 54)
  }

  /// Each has its 44 pt, and no more room than that is spent.
  @Test func standsSmallControlsApart() {
    // What a row is wider than its controls.
    let gaps = { (sides: [CGFloat], spacing: CGFloat) -> CGFloat in
      let row = RycoTouchRow(spacing: spacing) {
        ForEach(sides, id: \.self) { Color.clear.frame(width: $0, height: 28) }
      }
      return self.size(row, .large).width - sides.reduce(0, +)
    }
    #expect(gaps([28], 0) == 0)
    // 8 pt of the one and 6 pt of the other.
    #expect(gaps([28, 32], 0) == 14)
    // A wide one needs nothing beyond its own edge.
    #expect(gaps([28, 32, 100], 0) == 20)
    #expect(gaps([28, 32], 20) == 20)
  }

  /// Too narrow for both buttons, the notice puts one under the other.
  @Test(arguments: sizes) func keepsANoticesButtonsApart(typeSize: DynamicTypeSize) {
    let button = Button("Go") {}.buttonStyle(.rycoNotice())
    let notice = { (width: CGFloat) in
      self.size(
        RycoNotice("", tone: .info) {
          button
          button
        }.frame(width: width), typeSize
      ).height
    }
    let height = size(button, typeSize).height
    // From one button's top to the next one's.
    let step = notice(2 * .ryco.x3_5 + size(button, typeSize).width) - notice(2000)
    #expect(step >= max(44, height), "\(step)")
  }

  /// The looks: the padding around one line of text, as before.
  @Test func leavesTheLooks() {
    #expect(size(Button("Go") {}.buttonStyle(.rycoPrimary), .large).height == 43)
    #expect(size(Button("Go") {}.buttonStyle(.rycoPrimary(.compact)), .large).height == 39)
    #expect(size(Button("Go") {}.buttonStyle(.rycoPrimary), .xSmall).height < 43)
  }
}

@Suite struct RunningTimeTests {
  private let start = Date(timeIntervalSinceReferenceDate: 1_000)

  /// The words of the core's `durationLabel`.
  @Test(arguments: [
    (-3, "0 s"), (42.9, "42 s"), (60, "1 min"), (840, "14 min"), (3_600, "1 h 0 min"),
    (7_530, "2 h 5 min"),
  ])
  func reads(seconds: TimeInterval, label: String) {
    #expect(RycoRunningTime.label(from: start, to: start.addingTimeInterval(seconds)) == label)
  }

  @Test func ticksOnlyWhenItReadsDifferently() {
    func ticks(at elapsed: TimeInterval) -> [TimeInterval] {
      RycoRunningTime.Schedule(start: start)
        .entries(from: start.addingTimeInterval(elapsed), mode: .normal)
        .prefix(3).map { $0.timeIntervalSince(start) }
    }
    #expect(ticks(at: 57.4) == [57, 58, 59])
    #expect(ticks(at: 59) == [59, 60, 120])
    #expect(ticks(at: 200) == [180, 240, 300])
  }
}

/// The heights of the approved design, in points.
@MainActor @Suite struct InboxTests {
  private func height(_ view: some View, _ size: DynamicTypeSize = .large) -> CGFloat {
    NSHostingView(rootView: view.frame(width: 440).rycoRoot().dynamicTypeSize(size))
      .fittingSize.height
  }

  private func row(_ kind: RycoInboxRowStyle.Kind) -> some View {
    Button {
    } label: {
      RycoInboxRow(
        "Port the importer to streams", now: .init("Approval", tone: .warning, glyph: .approval),
        parts: [.init("data-tools"), .init("#660 merged", glyph: .merge), .init("", isLoading: true)])
    }
    .buttonStyle(.rycoInboxRow(kind))
  }

  @Test func rowsHaveTheirHeights() {
    #expect(height(row(.card)) == 56)
    #expect(height(row(.compact)) == 50)
    #expect(height(row(.regular)) == 52)
    #expect(height(RycoInboxHeading("Recent")) == 34)
    #expect(height(RycoInboxHeading("Needs you", isTop: true)) == 30)
    #expect(height(RycoInboxHeading("2 chats", isQuiet: true)) == 34)
    #expect(height(RycoInboxGroup("3 delegated", isExpanded: false)) == 24)
    #expect(
      height(RycoInboxFold("Working", count: 1, isExpanded: true, detail: "", detailStart: nil) {})
        == 38)
    #expect(height(RycoInboxFoot("Archived 3", glyph: .archive, trailing: .opens)) == 44)
    #expect(height(RycoSlimLine("Checking 3 machines")) == 28)
  }

  private func group(isExpanded: Bool = false) -> some View {
    Button {
    } label: {
      RycoInboxRow(
        "Native iPhone app", capsule: .init("Approval", glyph: .approval), isExpanded: isExpanded,
        parts: [.init("mobile", glyph: .group), .init("6 chats")])
    }
    .buttonStyle(.rycoInboxRow(.compact))
    .rycoInboxCapsule {}
  }

  private var member: some View {
    Button {
    } label: {
      RycoInboxRow("Port the composer", now: .init("1 h ago", tone: .plain), parts: [])
    }
    .buttonStyle(.rycoInboxRow(.member, indent: 16))
  }

  @Test func aGroupAndItsChatsHaveTheirHeights() {
    #expect(height(RycoInboxCapsule(.init("Approval", glyph: .approval))) == 26)
    // Neither the capsule nor the arrow makes the row higher than a chat's.
    #expect(height(group()) == 50)
    #expect(height(group(isExpanded: true)) == 50)
    #expect(height(member) == 44)
    #expect(height(RycoInboxGroupEnd(more: "Show 15 finished", close: "Close") {} onClose: {}) == 44)
    #expect(height(RycoInboxGroupEnd(more: nil, close: "Close") {} onClose: {}) == 44)
  }

  @Test(arguments: DynamicTypeSize.allCases) func aGroupGrowsWithTheText(size: DynamicTypeSize) {
    #expect(height(group(), size) >= 50)
    #expect(height(member, size) >= 44)
    if size.isAccessibilitySize {
      #expect(height(group(), size) > height(member, size))
      let end = RycoInboxGroupEnd(more: "Show 15 finished", close: "Close") {} onClose: {}
      #expect(height(end, size) >= 88)
    }
  }

  @Test(arguments: DynamicTypeSize.allCases) func growsWithTheText(size: DynamicTypeSize) {
    for kind in RycoInboxRowStyle.Kind.allCases {
      #expect(height(row(kind), size) >= kind.minHeight)
    }
    if size.isAccessibilitySize { #expect(height(row(.regular), size) > 100) }
  }

  @Test func theMachineControlGrowsOnlyForALongName() {
    func size(_ title: String, _ size: DynamicTypeSize, in room: CGFloat? = nil) -> CGSize {
      let control = RycoMachineControl(title, detail: "Online", kind: nil, warns: true) {}
      return NSHostingView(
        rootView: HStack(spacing: 0) { control }.frame(maxWidth: room).rycoRoot()
          .dynamicTypeSize(size)
      ).fittingSize
    }
    #expect(size("3 machines", .large) == CGSize(width: 164, height: 44))
    let long = size("A machine with a very long name", .large)
    #expect(long.width > 200)
    #expect(long.height == 44)
    let narrow = size("A machine with a very long name", .xxxLarge, in: 200)
    #expect(narrow.width <= 200)
    #expect(narrow.height == 44)
  }
}
