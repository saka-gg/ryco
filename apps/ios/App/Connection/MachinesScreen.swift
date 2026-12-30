import RycoDesign
import RycoRuntime
import SwiftUI

/// Machines as a sheet. A link can name the machine whose page opens above the list.
struct MachinesSheet: View {
  let linkedMachine: String?

  @Environment(Router.self) private var router
  @State private var openedLink = false

  var body: some View {
    MachinesScreen()
      .onAppear {
        guard !openedLink, let linkedMachine else { return }
        openedLink = true
        router.open(SettingsMachineRoute(environmentId: linkedMachine))
      }
  }
}

/// The Hub's machines and the ones paired directly. A row identifies and says how the machine is;
/// its page acts.
struct MachinesScreen: View {
  @Environment(\.connectionTexts) private var texts
  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router

  var body: some View {
    TopicReader(ConnectionMachinesTopic()) { machines, state in
      if !state.loading {
        ScrollView {
          VStack(alignment: .leading, spacing: 0) {
            Button(texts.pairDirect) { router.open(ConnectionsNewRoute()) }
              .buttonStyle(PairDirectlyStyle())
              .padding(.horizontal, .ryco.listInset)
              .padding(.top, .ryco.x3)
              .accessibilityLabel(texts.pairMachine)
              .accessibilityIdentifier("machines.pair")
            HubSection()
            Text(state.title)
              .rycoFont(.footnote, .medium)
              .foregroundStyle(.ryco.foregroundMuted)
              .accessibilityAddTraits(.isHeader)
              .padding(.horizontal, .ryco.pageInset)
              .padding(.top, 26)
              .padding(.bottom, .ryco.x2)
            let rows = machines.lists.rows.rows.map(\.value)
            if rows.isEmpty {
              RycoEmptyState(state.emptyTitle, detail: state.emptyDetail, variant: .plain)
                .padding(.horizontal, .ryco.pageInset)
                .padding(.vertical, .ryco.x6)
                .accessibilityIdentifier("machines.empty")
            } else {
              MachineList(rows: rows, id: \.id) {
                SettingsMachineRoute(environmentId: $0.id)
              } machine: {
                $0
              }
              MachineFooter(state.footer)
            }
          }
          .padding(.bottom, .ryco.x10)
        }
        .refreshable { await core.attempt(HubRefreshMachinesCommand(), orSay: texts.refreshFailed) }
      } else {
        ProgressView().tint(.ryco.spinner)
      }
    }
  }
}

/// Machines as rows of one card; nothing without any.
struct MachineList<Row>: View {
  let rows: [Row]
  let id: KeyPath<Row, String>
  let route: (Row) -> SettingsMachineRoute
  let machine: (Row) -> ConnectionMachineRow

  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    if !rows.isEmpty {
      VStack(spacing: 0) {
        ForEach(rows, id: id) { row in
          let route = route(row)
          RouteLink(route) { MachineRow(machine: machine(row)) }
            .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
            .overlay(alignment: .top) {
              if row[keyPath: id] != rows.first?[keyPath: id] {
                MachineDivider(inset: textSize.isAccessibilitySize ? .ryco.x3_5 : 58)
              }
            }
            .accessibilityIdentifier(
              "\(route.nodeId == nil ? "machines" : "hub").row.\(route.environmentId)")
        }
      }
      .machineCard()
    }
  }
}

private struct PairDirectlyStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .rycoFont(.body, .bold)
      .foregroundStyle(.ryco.primaryForeground)
      .frame(maxWidth: .infinity, minHeight: 48)
      .background(.ryco.primary, in: .ryco(.card))
      .opacity(configuration.isPressed ? 0.8 : 1)
  }
}

private struct MachineRow: View {
  @Environment(\.connectionTexts) private var texts
  let machine: ConnectionMachineRow

  @Environment(\.dynamicTypeSize) private var textSize

  /// The largest text takes the room of the symbol, and as many lines as it needs.
  private var isLarge: Bool { textSize.isAccessibilitySize }

  var body: some View {
    HStack(spacing: .ryco.x3) {
      if !isLarge {
        MachineAvatar(kind: machine.kind, tone: machine.tone, size: 34, cutout: .ryco.card)
          .opacity(dimming)
      }
      VStack(alignment: .leading, spacing: .ryco.x0_5) {
        Text(machine.label)
          .rycoFont(size: 16, .medium)
          .foregroundStyle(.ryco.foreground)
          .lineLimit(isLarge ? nil : 1)
        detail.lineLimit(isLarge ? nil : 1)
        if let hint = machine.hint { Text(hint).lineLimit(isLarge ? nil : 2) }
        if let notice = machine.notice {
          Text(notice).foregroundStyle(.ryco.machineNotice).lineLimit(isLarge ? nil : 2)
        }
      }
      .rycoFont(size: 13)
      .foregroundStyle(.ryco.foregroundMuted)
      .multilineTextAlignment(.leading)
      .frame(maxWidth: .infinity, alignment: .leading)
      .opacity(dimming)
      HStack(spacing: .ryco.x1_5) {
        if machine.selected {
          RycoSymbol("checkmark", size: 17, weight: .semibold)
            .foregroundStyle(.ryco.machineManage)
        }
        RycoSymbol("chevron.right", size: 14, weight: .semibold)
          .foregroundStyle(.ryco.foregroundTertiary)
      }
    }
    .padding(.vertical, .ryco.x2_5)
    .padding(.leading, .ryco.x3_5)
    .padding(.trailing, .ryco.x3)
    .frame(minHeight: 62)
    .contentShape(.rect)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(machine.accessibilityLabel)
    .accessibilityHint(texts.openMachine)
    .accessibilityAddTraits(machine.selected ? [.isButton, .isSelected] : .isButton)
  }

  private var dimming: Double { machine.dimmed ? MachineAvatar.dimmed : 1 }

  private var detail: Text {
    let status = Text(machine.status)
      .foregroundStyle(machine.statusConnecting ? .ryco.machineNotice : .ryco.foregroundMuted)
    return Text("\(status)\(machine.detailRest)")
  }
}

/// A machine's symbol in its status ring, from the core's own words for both.
struct MachineAvatar: View {
  static let dimmed = 0.45

  let kind: ConnectionMachineKind
  let tone: ConnectionMachineTone
  let size: CGFloat
  let cutout: Color

  var body: some View {
    RycoMachineAvatar(
      RycoMachineKind(rawValue: kind.rawValue) ?? .desktop, tone: ring, size: size,
      showsDot: true, cutout: cutout)
  }

  private var ring: RycoMachineTone {
    switch tone {
    case .connected: .connected
    case .connecting: .connecting
    case .offline: .offline
    }
  }
}
