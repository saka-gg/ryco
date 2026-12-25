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

/// A machine as the picker lists it.
public struct RycoMachine<ID: Hashable>: Identifiable {
  public var id: ID
  public var name: String
  public var kind: RycoMachineKind
  public var tone: RycoMachineTone
  /// Under the name on the button: "Connected", "View only", "Connecting…", "Offline".
  public var status: String
  /// In the list: how it is reached, or when it was last seen.
  public var detail: String

  public init(
    id: ID, name: String, kind: RycoMachineKind, tone: RycoMachineTone, status: String,
    detail: String
  ) {
    self.id = id
    self.name = name
    self.kind = kind
    self.tone = tone
    self.status = status
    self.detail = detail
  }
}

extension RycoMachine: Equatable {}
extension RycoMachine: Sendable where ID: Sendable {}

/// What the picker's button shows.
enum RycoMachinePickerFace<ID: Hashable>: Equatable {
  case machine(RycoMachine<ID>)
  /// Every machine: the reachable ones stacked, at most three.
  case all(stack: [RycoMachine<ID>], status: String)

  /// With `allowsAll` off the button always shows one machine: the selected one, else the first
  /// online one, else the first.
  init(machines: [RycoMachine<ID>], selection: ID?, allowsAll: Bool, allStatus: String) {
    let online = machines.filter { $0.tone != .offline }
    if let selected = machines.first(where: { $0.id == selection }) {
      self = .machine(selected)
    } else if !allowsAll, let fallback = online.first ?? machines.first {
      self = .machine(fallback)
    } else {
      self = .all(stack: Array(online.prefix(3)), status: allStatus)
    }
  }

  /// Changes when the button shows another machine.
  var key: ID? {
    if case .machine(let machine) = self { machine.id } else { nil }
  }

  var name: String {
    if case .machine(let machine) = self { machine.name } else { "All machines" }
  }

  var status: String {
    switch self {
    case .machine(let machine): machine.status
    case .all(_, let status): status
    }
  }
}

/// The machine picker at a tab's top left. It narrows the tab to one machine, or opens Machines.
public struct RycoMachinePicker<ID: Hashable>: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var isPresented = false
  @State private var picks = 0
  @State private var opensManage = false
  @Binding private var selection: ID?
  private let machines: [RycoMachine<ID>]
  private let title: String
  private let allowsAll: Bool
  private let allStatus: String
  private let allDetail: String
  private let onManage: () -> Void

  /// - Parameters:
  ///   - selection: nil is every machine.
  ///   - title: the list's heading, naming what the tab shows.
  ///   - allowsAll: offers "All machines"; off for a tab that reads one machine at a time.
  ///   - allStatus: what the button says under "All machines", such as "2 online".
  ///   - allDetail: what the list says under "All machines", such as "2 of 3 online".
  public init(
    _ machines: [RycoMachine<ID>], selection: Binding<ID?>, title: String = "Show work from",
    allowsAll: Bool = true, allStatus: String, allDetail: String,
    onManage: @escaping () -> Void
  ) {
    self.machines = machines
    _selection = selection
    self.title = title
    self.allowsAll = allowsAll
    self.allStatus = allStatus
    self.allDetail = allDetail
    self.onManage = onManage
  }

  private var face: RycoMachinePickerFace<ID> {
    RycoMachinePickerFace(
      machines: machines, selection: selection, allowsAll: allowsAll, allStatus: allStatus)
  }

  public var body: some View {
    Button {
      isPresented = true
    } label: {
      RycoMachinePickerLabel(face: face)
        .animation(RycoMotion.fade.animation(reduceMotion: reduceMotion), value: face.key)
    }
    .buttonStyle(PickerButtonStyle(isOpen: isPresented))
    .accessibilityLabel("Machine: \(face.name), \(face.status). \(title)")
    .sensoryFeedback(.selection, trigger: picks)
    .rycoPopover(isPresented: $isPresented, width: 290) {
      ScrollView {
        RycoMachinePickerList(
          machines: machines, selected: face.key, title: title, allowsAll: allowsAll,
          allDetail: allDetail,
          onSelect: { id in
            picks += 1
            isPresented = false
            selection = id
          },
          onManage: {
            opensManage = true
            isPresented = false
          })
      }
      .scrollBounceBehavior(.basedOnSize)
      // Nothing can be presented before the popover has left.
      .onDisappear {
        if opensManage { onManage() }
        opensManage = false
      }
    }
  }
}

private struct PickerButtonStyle: ButtonStyle {
  let isOpen: Bool

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .background {
        if isOpen || configuration.isPressed { Capsule().fill(MachinePickerColor.pressed) }
      }
      .contentShape(RycoTouchShape(.capsule))
  }
}

/// Fills that only the picker uses.
private enum MachinePickerColor {
  static let pressed = Color(light: "rgba(0,0,0,0.05)", dark: "rgba(255,255,255,0.06)")
  static let rowPressed = Color(light: "rgba(0,0,0,0.05)", dark: "rgba(255,255,255,0.07)")
  static let chevron = Color(light: "#8e8e93", dark: "#999999")
  static let check = Color(light: "#262626", dark: "#ffffff")
}

struct RycoMachinePickerLabel<ID: Hashable>: View {
  let face: RycoMachinePickerFace<ID>

  var body: some View {
    HStack(spacing: .ryco.x2) {
      avatar
        .id(face.key)
        .transition(.opacity)
      VStack(alignment: .leading, spacing: 0) {
        Text(face.name)
          .rycoFont(size: 15, lineHeight: 18, .bold)
          .foregroundStyle(.ryco.foreground)
          .truncated(toWidth: 130)
        Text(face.status)
          .rycoFont(size: 11, lineHeight: 13)
          .foregroundStyle(statusColor)
          .fixedSize()
      }
      .lineLimit(1)
      .id(face.key)
      .transition(
        .asymmetric(
          insertion: .offset(y: -4).combined(with: .opacity), removal: .identity))
      RycoSymbol("chevron.down", size: 10, weight: .bold)
        .foregroundStyle(MachinePickerColor.chevron)
    }
    .padding(.leading, .ryco.x1)
    .padding(.trailing, .ryco.x2_5)
    .frame(minHeight: 38)
  }

  @ViewBuilder private var avatar: some View {
    switch face {
    case .machine(let machine):
      RycoMachineAvatar(machine.kind, tone: machine.tone, size: 30, iconSize: 17, showsDot: true)
    case .all(let stack, _) where stack.isEmpty:
      RycoMachineAvatar(systemImage: "square.grid.2x2", tone: .offline, size: 30, iconSize: 17)
    case .all(let stack, _):
      HStack(spacing: -8) {
        ForEach(stack) { machine in
          RycoMachineAvatar(machine.kind, tone: machine.tone, size: 24, iconSize: 13, hasRim: true)
        }
      }
    }
  }

  private var statusColor: Color {
    if case .machine(let machine) = face, machine.tone != .connected { return machine.tone.color }
    return .ryco.machineMuted
  }
}

/// The picker's list.
struct RycoMachinePickerList<ID: Hashable>: View {
  let machines: [RycoMachine<ID>]
  let selected: ID?
  let title: String
  let allowsAll: Bool
  let allDetail: String
  var animates = true
  let onSelect: (ID?) -> Void
  let onManage: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(title)
        .rycoFont(size: 12, lineHeight: 16)
        .foregroundStyle(.ryco.machineMuted)
        .padding(EdgeInsets(top: 6, leading: 10, bottom: 4, trailing: 10))
        .accessibilityAddTraits(.isHeader)
      if allowsAll {
        row(
          "All machines", detail: allDetail, tone: nil,
          isSelected: selected == nil, index: 0, action: { onSelect(nil) }
        ) {
          RycoMachineAvatar(systemImage: "square.grid.2x2", tone: nil, size: 30, iconSize: 17)
        }
      }
      ForEach(Array(machines.enumerated()), id: \.element.id) { index, machine in
        row(
          machine.name, detail: machine.detail, tone: machine.tone,
          isSelected: machine.id == selected, index: index + (allowsAll ? 1 : 0),
          action: { onSelect(machine.id) }
        ) {
          RycoMachineAvatar(
            machine.kind, tone: machine.tone, size: 34, iconSize: 17, showsDot: true)
        }
      }
      Rectangle()
        .fill(.ryco.subtleStrong)
        .frame(height: 1)
        .padding(.vertical, .ryco.x1_5)
        .padding(.horizontal, .ryco.x2)
      row(
        "Manage machines…", detail: nil, tone: nil, isSelected: false,
        index: machines.count + (allowsAll ? 1 : 0), isManage: true, action: onManage
      ) {
        RycoSymbol("gearshape", size: 15).foregroundStyle(.ryco.machineManage)
      }
    }
    .padding(.ryco.x2)
  }

  private func row(
    _ title: String, detail: String?, tone: RycoMachineTone?, isSelected: Bool, index: Int,
    isManage: Bool = false, action: @escaping () -> Void, @ViewBuilder avatar: () -> some View
  ) -> some View {
    Button(action: action) {
      HStack(spacing: 11) {
        avatar().frame(width: 34)
        VStack(alignment: .leading, spacing: 0) {
          Text(title)
            .rycoFont(size: 14.5, lineHeight: 19, isManage ? .medium : .bold)
            .foregroundStyle(isManage ? .ryco.machineManage : .ryco.foreground)
          if let detail {
            HStack(spacing: 5) {
              if let tone { Circle().fill(tone.color).frame(width: 6, height: 6) }
              Text(detail)
                .rycoFont(size: 12, lineHeight: 16)
                .foregroundStyle(.ryco.machineMuted)
            }
          }
        }
        .lineLimit(1)
        .frame(maxWidth: .infinity, alignment: .leading)
        if isSelected {
          RycoSymbol("checkmark", size: 15, weight: .semibold)
            .foregroundStyle(MachinePickerColor.check)
        }
      }
      .padding(.vertical, 9)
      .padding(.horizontal, .ryco.x2_5)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress(opacity: 1, fill: MachinePickerColor.rowPressed, in: .ryco(.control)))
    .accessibilityAddTraits(isSelected ? .isSelected : [])
    .modifier(DropIn(index: index, isEnabled: animates))
  }
}

/// Rows fade in one after another while they drop 4 pt into place.
private struct DropIn: ViewModifier {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var isShown = false
  let index: Int
  let isEnabled: Bool

  func body(content: Content) -> some View {
    let isVisible = isShown || reduceMotion || !isEnabled
    content
      .opacity(isVisible ? 1 : 0)
      .offset(y: isVisible ? 0 : -4)
      .animation(.ryco(.fade).delay(Double(index) * 0.035), value: isShown)
      .onAppear { isShown = true }
  }
}

extension Color {
  /// A color with a light and a dark value, in CSS notation, for the rare one that is no token.
  fileprivate init(light: String, dark: String) {
    guard let light = RycoRGBA(css: light), let dark = RycoRGBA(css: dark) else {
      preconditionFailure("Not a color")
    }
    self.init(RycoRGBA.dynamicColor(light: light, dark: dark))
  }
}

extension View {
  /// As wide as its content, up to a width.
  fileprivate func truncated(toWidth width: CGFloat) -> some View {
    frame(maxWidth: width, alignment: .leading).fixedSize(horizontal: true, vertical: false)
  }
}
