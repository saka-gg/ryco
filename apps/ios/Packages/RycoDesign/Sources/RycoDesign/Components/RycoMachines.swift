import SwiftUI

/// What kind of machine a node runs on. The raw values are the ones a node sends.
public enum RycoMachineKind: String, CaseIterable, Sendable {
  case laptop
  case desktop
  case miniPC = "mini-pc"
  case workstation
  case server
  case cloud
  case linux
  case windows

  /// The SF Symbol every place draws this kind with.
  public var systemImage: String {
    switch self {
    case .laptop: "laptopcomputer"
    case .desktop: "desktopcomputer"
    case .miniPC: "macmini"
    case .workstation: "macpro.gen3"
    case .server: "server.rack"
    case .cloud: "cloud"
    case .linux: "terminal"
    case .windows: "pc"
    }
  }
}

/// How a machine is connected, as its ring and dot show it.
public enum RycoMachineTone: CaseIterable, Sendable {
  case connected
  case connecting
  case offline

  public var color: Color {
    switch self {
    case .connected: .ryco.machineConnected
    case .connecting: .ryco.machineConnecting
    case .offline: .ryco.machineOffline
    }
  }

  var ringColor: Color {
    switch self {
    case .connected, .connecting: color.opacity(0.85)
    case .offline: Color(css: "rgba(142,142,152,0.4)")!
    }
  }
}

/// A machine kind's symbol in the icon color.
public struct RycoMachineIcon: View {
  private let kind: RycoMachineKind
  private let size: CGFloat

  public init(_ kind: RycoMachineKind, size: CGFloat = 20) {
    self.kind = kind
    self.size = size
  }

  public var body: some View {
    RycoSymbol(kind.systemImage, size: size).foregroundStyle(.ryco.icon)
  }
}

/// A machine's symbol in a disc, with a ring for how it is connected and, optionally, a dot. The
/// ring pulses while the machine connects.
public struct RycoMachineAvatar: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  private let systemImage: String
  private let tone: RycoMachineTone?
  private let size: CGFloat
  private let iconSize: CGFloat
  private let showsDot: Bool
  private let hasRim: Bool
  private let cutout: Color

  /// - Parameters:
  ///   - tone: nil draws no ring.
  ///   - iconSize: half the size when nil.
  ///   - hasRim: a rim in the `cutout` color, so stacked avatars read as separate discs.
  ///   - cutout: the color behind the avatar, which the dot is cut out of.
  public init(
    _ kind: RycoMachineKind, tone: RycoMachineTone?, size: CGFloat = 30, iconSize: CGFloat? = nil,
    showsDot: Bool = false, hasRim: Bool = false, cutout: Color = .ryco.screen
  ) {
    self.init(
      systemImage: kind.systemImage, tone: tone, size: size, iconSize: iconSize,
      showsDot: showsDot, hasRim: hasRim, cutout: cutout)
  }

  init(
    systemImage: String, tone: RycoMachineTone?, size: CGFloat, iconSize: CGFloat? = nil,
    showsDot: Bool = false, hasRim: Bool = false, cutout: Color = .ryco.screen
  ) {
    self.systemImage = systemImage
    self.tone = tone
    self.size = size
    self.iconSize = iconSize ?? (size * 0.5).rounded()
    self.showsDot = showsDot
    self.hasRim = hasRim
    self.cutout = cutout
  }

  public var body: some View {
    RycoSymbol(systemImage, size: iconSize)
      .foregroundStyle(.ryco.machineIcon)
      .frame(width: size, height: size)
      .background(.ryco.machineAvatar, in: .circle)
      .overlay { if hasRim { Circle().strokeBorder(cutout, lineWidth: 2) } }
      .background { if let tone { ring(tone) } }
      .overlay(alignment: .bottomTrailing) {
        if showsDot, let tone {
          Circle()
            .fill(tone.color)
            .strokeBorder(cutout, lineWidth: 2)
            .frame(width: 10, height: 10)
            .offset(x: 1, y: 1)
        }
      }
      .animation(
        reduceMotion ? nil : .timingCurve(0.25, 0.1, 0.25, 1, duration: 0.35), value: tone
      )
      .accessibilityHidden(true)
  }

  private static let ringWidth: CGFloat = 1.5
  private static let pulseWidth: CGFloat = 4

  @ViewBuilder private func ring(_ tone: RycoMachineTone) -> some View {
    if tone == .connecting, !reduceMotion {
      // Only opacity and scale move, so the pulse costs no layout.
      PhaseAnimator([0.0, 1.0]) { progress in
        let start = (size / 2 + Self.ringWidth) / (size / 2 + Self.pulseWidth)
        ZStack {
          steadyRing(tone).opacity(1 - (1 - 0.18 / 0.85) * progress)
          Circle()
            .strokeBorder(tone.color.opacity(0.18), lineWidth: Self.pulseWidth - Self.ringWidth)
            .padding(-Self.pulseWidth)
            .scaleEffect(start + (1 - start) * progress)
            .opacity(progress)
        }
      } animation: { _ in
        .easeInOut(duration: 0.65)
      }
    } else {
      steadyRing(tone)
    }
  }

  private func steadyRing(_ tone: RycoMachineTone) -> some View {
    Circle()
      .strokeBorder(tone.ringColor, lineWidth: Self.ringWidth)
      .padding(-Self.ringWidth)
  }
}

/// A machine as ``RycoMachinePanel`` lists it.
public struct RycoMachine: Identifiable, Equatable, Sendable {
  public var id: String
  public var name: String
  public var kind: RycoMachineKind
  /// Under its name: "Laptop", or how it is reached.
  public var kindName: String
  public var tone: RycoMachineTone
  /// "Online", "Reconnecting", "Offline".
  public var state: String

  public init(
    id: String, name: String, kind: RycoMachineKind, kindName: String, tone: RycoMachineTone,
    state: String
  ) {
    self.id = id
    self.name = name
    self.kind = kind
    self.kindName = kindName
    self.tone = tone
    self.state = state
  }
}

/// The control at a tab's top left: which machines the tab shows, and how they are reached. It
/// keeps its size, whatever it says.
public struct RycoMachineControl: View {
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  private let title: String
  private let detail: String
  private let kind: RycoMachineKind?
  private let warns: Bool
  private let action: () -> Void

  /// - Parameters:
  ///   - kind: nil for several machines.
  ///   - warns: some machine it speaks for is not online.
  public init(
    _ title: String, detail: String, kind: RycoMachineKind?, warns: Bool,
    action: @escaping () -> Void
  ) {
    self.title = title
    self.detail = detail
    self.kind = kind
    self.warns = warns
    self.action = action
  }

  public var body: some View {
    Button(action: action) {
      HStack(spacing: .ryco.x2) {
        MachineGlyph(kind: kind, warns: warns)
        VStack(alignment: .leading, spacing: 0) {
          Text(title).rycoFont(size: 13, lineHeight: 17, .bold)
          Text(detail)
            .rycoFont(size: 11, lineHeight: 14)
            .foregroundStyle(.ryco.foregroundSecondary)
        }
        .lineLimit(1)
      }
      .foregroundStyle(.ryco.foreground)
      // As a bar's text, it stops growing where it would no longer fit.
      .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
      .padding(.horizontal, 11)
      // Wider only for a long name, as far as the bar has room.
      .frame(minWidth: dynamicTypeSize.isAccessibilitySize ? 170 : 162, alignment: .leading)
      .frame(height: 42)
      .rycoGlass(in: .capsule)
      .contentShape(RycoTouchShape(.capsule))
    }
    .buttonStyle(.rycoPress)
  }
}

private struct MachineGlyph: View {
  let kind: RycoMachineKind?
  let warns: Bool

  var body: some View {
    RycoLineIcon(kind?.lineGlyph ?? .machines, size: 20)
      .overlay(alignment: .bottomTrailing) {
        if warns {
          RycoLineIcon(.warning, size: 12)
            .foregroundStyle(.ryco.warning)
            .padding(1)
            .background(.ryco.screen, in: RoundedRectangle(cornerRadius: 5))
            .offset(x: 6, y: 5)
        }
      }
  }
}

/// What opens under ``RycoMachineControl``: all machines, or one of them.
public struct RycoMachinePanel: View {
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  private let all: (title: String, detail: String)?
  private let machines: [RycoMachine]
  private let selection: String?
  private let retryTitle: String?
  private let manageTitle: String
  private let onSelect: (String?) -> Void
  private let onRetry: () -> Void
  private let onManage: () -> Void

  /// - Parameters:
  ///   - all: the line for every machine and how many are online; nil while there is only one, or
  ///     where one is read at a time.
  ///   - selection: nil is every machine.
  ///   - retryTitle: nil while every machine is online.
  public init(
    all: (title: String, detail: String)?, machines: [RycoMachine], selection: String?,
    retryTitle: String?, manageTitle: String, onSelect: @escaping (String?) -> Void,
    onRetry: @escaping () -> Void, onManage: @escaping () -> Void
  ) {
    self.all = all
    self.machines = machines
    self.selection = selection
    self.retryTitle = retryTitle
    self.manageTitle = manageTitle
    self.onSelect = onSelect
    self.onRetry = onRetry
    self.onManage = onManage
  }

  public var body: some View {
    VStack(spacing: 0) {
      if let all {
        RycoPanelRow(isSelected: selection == nil, minHeight: 48) {
          onSelect(nil)
        } label: {
          if !isLarge { RycoLineIcon(.machines).foregroundStyle(.ryco.foregroundSecondary) }
          pair {
            Text(all.title).rycoFont(size: 15, lineHeight: 20, .medium)
          } end: {
            Text(all.detail)
              .rycoFont(size: 13, lineHeight: 17)
              .foregroundStyle(.ryco.foregroundSecondary)
          }
        }
        .accessibilityIdentifier("machines.all")
        line
      }
      ForEach(machines) { machine in
        RycoPanelRow(
          isSelected: selection == machine.id || machines.count == 1, minHeight: 48
        ) {
          onSelect(machine.id)
        } label: {
          if !isLarge {
            RycoLineIcon(machine.kind.lineGlyph).foregroundStyle(.ryco.foregroundSecondary)
          }
          pair {
            VStack(alignment: .leading, spacing: 0) {
              Text(machine.name)
                .rycoFont(size: 15, lineHeight: 20)
                .lineLimit(2)
              // The largest text has room for what tells the machines apart, and how they are.
              if !isLarge {
                Text(machine.kindName)
                  .rycoFont(size: 12, lineHeight: 16)
                  .foregroundStyle(.ryco.foregroundSecondary)
              }
            }
          } end: {
            state(of: machine)
          }
        }
        .accessibilityIdentifier("machines.\(machine.id)")
      }
      line
      if let retryTitle {
        RycoPanelRow(action: onRetry) {
          if !isLarge { RycoLineIcon(.retry, size: 18).foregroundStyle(.ryco.foregroundSecondary) }
          Text(retryTitle).rycoFont(size: 15, lineHeight: 20)
        }
        .accessibilityIdentifier("machines.retry")
      }
      RycoPanelRow(action: onManage) {
        if !isLarge { RycoLineIcon(.gear, size: 18).foregroundStyle(.ryco.foregroundSecondary) }
        Text(manageTitle).rycoFont(size: 15, lineHeight: 20)
      }
      .accessibilityIdentifier("machines.manage")
    }
  }

  private var isLarge: Bool { dynamicTypeSize.isAccessibilitySize }

  private var line: some View {
    RycoInboxLine().padding(.vertical, 5)
  }

  /// Side by side, or in the accessibility sizes one under the other.
  private func pair(
    @ViewBuilder _ start: () -> some View, @ViewBuilder end: () -> some View
  ) -> some View {
    let layout =
      isLarge
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
      : AnyLayout(HStackLayout(spacing: .ryco.x2))
    return layout {
      start().frame(maxWidth: .infinity, alignment: .leading)
      end()
    }
  }

  private func state(of machine: RycoMachine) -> some View {
    let isOnline = machine.tone == .connected
    return HStack(spacing: 5) {
      if !isOnline { RycoLineIcon(machine.tone == .offline ? .offline : .retry, size: 14) }
      Text(machine.state).rycoFont(size: 13, lineHeight: 17, isOnline ? .regular : .medium)
    }
    .foregroundStyle(isOnline ? .ryco.foregroundSecondary : .ryco.warning)
  }
}

/// ``RycoMachineControl`` with the panel it opens, for a tab that needs nothing else in either. It
/// narrows the tab to one machine, or opens Machines.
public struct RycoMachinePicker: View {
  @Environment(\.rycoLabels) private var words
  @State private var panel: Panel?
  @State private var picks = 0
  @Binding private var selection: String?
  private let machines: [RycoMachine]
  private let title: String?
  private let allowsAll: Bool
  private let allStatus: String
  private let allDetail: String
  private let look: Look
  private let onManage: () -> Void

  public enum Look: Sendable, Equatable {
    /// ``RycoMachineControl``, at a tab's top left.
    case control
    /// Its symbol alone, for a bar with a title and other buttons. The panel opens at the edge it
    /// stands at.
    case icon(HorizontalEdge)
  }

  private enum Panel: Identifiable {
    case machines
    var id: Self { self }
  }

  /// - Parameters:
  ///   - selection: nil is every machine.
  ///   - title: what the tab shows, for whoever listens to the screen.
  ///   - allowsAll: offers "All machines"; off for a tab that reads one machine at a time.
  ///   - allStatus: what the control says under "All machines", such as "2 online".
  ///   - allDetail: what the panel says beside "All machines", such as "2 of 3 online".
  public init(
    _ machines: [RycoMachine], selection: Binding<String?>, title: String? = nil,
    allowsAll: Bool = true, allStatus: String, allDetail: String,
    look: Look = .control, onManage: @escaping () -> Void
  ) {
    self.machines = machines
    _selection = selection
    self.title = title
    self.allowsAll = allowsAll
    self.allStatus = allStatus
    self.allDetail = allDetail
    self.look = look
    self.onManage = onManage
  }

  private var shown: RycoMachine? {
    Self.shown(of: machines, selection: selection, allowsAll: allowsAll)
  }

  /// The machine the control names, nil for all: the selected one, or where one is read at a time
  /// the first that is not away, else the first.
  nonisolated static func shown(
    of machines: [RycoMachine], selection: String?, allowsAll: Bool
  ) -> RycoMachine? {
    if let selected = machines.first(where: { $0.id == selection }) { return selected }
    if machines.count == 1 { return machines[0] }
    return allowsAll ? nil : machines.first { $0.tone != .offline } ?? machines.first
  }

  public var body: some View {
    let shown = shown
    let all = words["allMachines"] ?? "All machines"
    let machine = words["machine"] ?? "Machine"
    let action = title ?? words["from"] ?? "Show work from"
    let name = shown?.name ?? all
    let state = shown?.state ?? allStatus
    let warns = (shown.map { [$0] } ?? machines).contains { $0.tone != .connected }
    Group {
      switch look {
      case .control:
        RycoMachineControl(name, detail: state, kind: shown?.kind, warns: warns) {
          panel = .machines
        }
      case .icon:
        Button {
          panel = .machines
        } label: {
          MachineGlyph(kind: shown?.kind, warns: warns)
            .foregroundStyle(shown == nil ? .ryco.icon : .ryco.accentStrong)
            .frame(width: .ryco.touchTarget, height: .ryco.touchTarget)
            .contentShape(.rect)
        }
        .buttonStyle(.rycoPress(opacity: 0.6))
      }
    }
    .accessibilityLabel("\(machine): \(name), \(state). \(action)")
    .sensoryFeedback(.selection, trigger: picks)
    .rycoPanel(
      item: $panel, place: { _ in .header(look == .icon(.trailing) ? .trailing : .leading, width: 316) }
    ) { _ in
      RycoMachinePanel(
        all: allowsAll && machines.count > 1 ? (all, allDetail) : nil,
        machines: machines, selection: shown?.id, retryTitle: nil, manageTitle: words["manage"] ?? "Manage machines…"
      ) { id in
        panel = nil
        // With one machine there is nothing to choose.
        guard machines.count > 1 else { return }
        picks += 1
        selection = id
      } onRetry: {
      } onManage: {
        panel = nil
        onManage()
      }
    }
  }
}
