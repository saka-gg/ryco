import RycoDesign
import RycoRuntime
import SwiftUI

/// The controls inside the card, on one line at its bottom.
struct ComposerFooter: View {
  @Bindable var model: ComposerModel

  var body: some View {
    if let dictation = model.dictation.store.state, model.dictation.isActive {
      ComposerDictationBar(dictation: model.dictation, state: dictation)
    } else {
      controls
    }
  }

  @ViewBuilder private var controls: some View {
    let state = model.chat.state
    HStack(alignment: .bottom, spacing: 0) {
      HStack(spacing: .ryco.x0_5) {
        ComposerAttachButton(model: model)
        if let control = state?.model {
          ComposerModelPill(
            choice: model.modelChoice, control: control, isOpen: $model.showsModels,
            onContext: model.onContext
          )
          .accessibilityIdentifier("composer.model")
        }
        if state?.access != nil || state?.model?.options.isEmpty == false {
          ComposerMoreControls(model: model)
        }
      }
      .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
      RycoTouchRow {
        if !model.startsChat, let use = state?.contextUse {
          Button(action: model.onContext) {
            ComposerContextRing(use: use)
          }
          .buttonStyle(.rycoPress)
          .accessibilityLabel(use.accessibilityLabel)
          .accessibilityIdentifier("composer.context")
        }
        ComposerDictateButton(dictation: model.dictation)
        ComposerSendButton(model: model)
      }
      // What the touch areas of the menu and of the ring or the microphone need between them.
      .padding(.leading, 28)
    }
    .padding([.horizontal, .bottom], .ryco.x2)
  }
}

extension View {
  /// 44 pt for a control drawn 24 pt tall. The clip, the model and the menu stand 2 pt apart to
  /// leave the model its width; the outer two reach outwards instead.
  func composerHitArea(leading: CGFloat = 0, trailing: CGFloat = 0) -> some View {
    contentShape(.interaction, HitArea(leading: leading, trailing: trailing))
  }
}

private struct HitArea: Shape {
  let leading: CGFloat
  let trailing: CGFloat
  func path(in rect: CGRect) -> Path {
    Path(
      CGRect(
        x: rect.minX - leading, y: rect.minY - 10, width: leading + rect.width + trailing,
        height: rect.height + 20))
  }
}

extension ComposerEffortTone {
  var color: Color {
    switch self {
    case .low: .ryco.reasoningLow
    case .medium: .ryco.reasoningMedium
    case .high: .ryco.reasoningHigh
    case .xhigh: .ryco.reasoningXhigh
    case .max: .ryco.reasoningMax
    case .ultra: .ryco.reasoningUltra
    case .ultracode: .ryco.reasoningUltracode
    case .thinking: .ryco.reasoningThinking
    case .off: .ryco.reasoningOff
    }
  }
}

/// What the next message runs on. Opens the model picker.
struct ComposerModelPill: View {
  let choice: ComposerModelChoice
  let control: ComposerModelControl
  @Binding var isOpen: Bool
  /// Opens what fills the context, with all about the prompt cache; nil where there is no chat.
  var onContext: (() -> Void)?

  var body: some View {
    let isEnabled = choice.isEnabled()
    Button {
      isOpen = true
    } label: {
      // A narrow phone has room for the name and little else; the picker says the rest.
      ViewThatFits(in: .horizontal) {
        content(showsEffort: true, showsWindow: true)
        content(showsEffort: true, showsWindow: false)
        content(showsEffort: false, showsWindow: false)
      }
      .frame(height: 24)
      .composerHitArea()
      // One line, 24 pt tall.
      .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }
    .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtleStrong))
    .disabled(!isEnabled)
    .opacity(isEnabled ? 1 : 0.5)
    .accessibilityLabel(control.accessibilityLabel)
    .rycoPopover(isPresented: $isOpen, width: ComposerModelPicker.width, arrowEdge: .bottom) {
      ComposerModelPicker(choice: choice, onContext: onContext)
    }
  }

  private func content(showsEffort: Bool, showsWindow: Bool) -> some View {
    HStack(spacing: .ryco.x1_5) {
      RycoProviderIcon(driver: control.provider, size: 16)
      // Room for "Opus 5.5": the name goes before the size of its window.
      Shortened(to: 56) {
        Text(control.label)
          .rycoFont(.label, .medium)
          .foregroundStyle(.ryco.foregroundMuted)
          .lineLimit(1)
      }
      if showsEffort, let effort = control.effort {
        Text(effort.label)
          .rycoFont(.label, .medium)
          .foregroundStyle(effort.tone.color)
          .fixedSize()
      }
      speed
      if showsWindow, let window = control.contextWindow {
        Text(window)
          .rycoFont(size: 10, .medium)
          .foregroundStyle(.ryco.foregroundMuted)
          .fixedSize()
          .padding(.horizontal, .ryco.x1)
          .overlay { RoundedRectangle(cornerRadius: 4).strokeBorder(.ryco.border, lineWidth: 1) }
      }
      RycoSymbol("chevron.down", size: 9).foregroundStyle(.ryco.iconSubtle)
    }
    .padding(.horizontal, .ryco.x1_5)
  }

  @ViewBuilder private var speed: some View {
    if let notice = control.speedNotice {
      if let symbol = notice.symbol {
        RycoSymbol(symbol, size: 11)
          .foregroundStyle(notice.muted ? Color.ryco.iconSubtle : .ryco.fastMode)
      }
    } else {
      switch control.speed {
      case .standard: EmptyView()
      case .fast: RycoSymbol("bolt.fill", size: 11).foregroundStyle(.ryco.fastMode)
      case .ultrafast:
        RycoSymbol("bolt.horizontal.fill", size: 11).foregroundStyle(.ryco.ultrafastMode)
      }
    }
  }
}

/// Tells `ViewThatFits` that a text still fits when it is cut to this width.
private struct Shortened: Layout {
  let width: CGFloat

  init(to width: CGFloat) { self.width = width }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    var size = subviews.first?.sizeThatFits(proposal) ?? .zero
    if proposal.width == nil { size.width = min(size.width, width) }
    return size
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
  }
}

/// Mode, access, tokens and what else the model lets the reader choose, in one menu.
private struct ComposerMoreControls: View {
  let model: ComposerModel

  @State private var isOpen = false

  var body: some View {
    let state = model.chat.state
    let isEnabled = state?.controlsEnabled ?? false
    Button {
      isOpen = true
    } label: {
      RycoSymbol("ellipsis", size: 15, weight: .semibold)
        .foregroundStyle(
          state?.access?.caution == true ? Color.ryco.accessCaution : .ryco.iconMuted)
        .frame(width: 24, height: 24)
        .composerHitArea(leading: 2, trailing: 18)
    }
    .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtleStrong, in: .circle))
    .disabled(!isEnabled)
    .opacity(isEnabled ? 1 : 0.4)
    .accessibilityLabel("More composer controls")
    .accessibilityValue(state?.access?.label ?? "")
    .accessibilityIdentifier("composer.controls")
    .rycoPopover(isPresented: $isOpen, width: 240, arrowEdge: .bottom) {
      RycoMenuPanel(actions, onSelect: select)
    }
  }

  private var actions: [RycoMenuAction] {
    let state = model.chat.state
    var groups: [[RycoMenuAction]] = (state?.model?.options ?? []).map { option in
      switch option.kind {
      case .boolean:
        [
          RycoMenuAction(
            id: Choice.option(option.id, option.enabled ? "off" : "on").id, title: option.label,
            isOn: option.enabled)
        ]
      case .select:
        [heading(option.label)]
          + option.choices.map {
            RycoMenuAction(
              id: Choice.option(option.id, $0.id).id, title: $0.label, isOn: $0.selected)
          }
      }
    }
    if let access = state?.access {
      groups += [
        policy("Mode", .mode, access.mode), policy("Access", .access, access.access),
        policy("Tokens", .tokens, access.tokens),
      ].filter { !$0.isEmpty }
    }
    return groups.enumerated().flatMap { index, group in
      var group = group
      if index > 0 { group[0].startsGroup = true }
      return group
    }
  }

  private func heading(_ title: String) -> RycoMenuAction {
    RycoMenuAction(id: "heading:\(title)", title: title, role: .heading)
  }

  private func policy(
    _ title: String, _ policy: ComposerPolicy, _ choices: [ComposerChoice]
  ) -> [RycoMenuAction] {
    if choices.isEmpty { return [] }
    return [heading(title)]
      + choices.map {
        RycoMenuAction(
          id: Choice.policy(policy, $0.id).id, title: $0.label, subtitle: $0.disabledReason,
          role: $0.caution && $0.selected ? .caution : nil, isOn: $0.selected,
          isDisabled: $0.disabledReason != nil)
      }
  }

  private func select(_ id: String) {
    switch Choice(id: id) {
    case .option(let option, let value): model.setOption(option, value)
    case .policy(let policy, let value): model.setPolicy(policy, value)
    case nil: break
    }
  }

  /// A menu entry knows itself only by a string.
  private enum Choice {
    case option(String, String)
    case policy(ComposerPolicy, String)

    private static let separator = "\u{1F}"

    var id: String {
      switch self {
      case .option(let option, let value): "option\(Self.separator)\(option)\(Self.separator)\(value)"
      case .policy(let policy, let value):
        "policy\(Self.separator)\(policy.rawValue)\(Self.separator)\(value)"
      }
    }

    init?(id: String) {
      let parts = id.components(separatedBy: Self.separator)
      guard parts.count == 3 else { return nil }
      if parts[0] == "option" {
        self = .option(parts[1], parts[2])
      } else if let policy = ComposerPolicy(rawValue: parts[1]) {
        self = .policy(policy, parts[2])
      } else {
        return nil
      }
    }
  }
}

/// How full the model's context window is: an empty ring without a number while that is not known.
private struct ComposerContextRing: View {
  let use: ComposerContextUse

  var body: some View {
    ZStack {
      Circle().inset(by: 2.25).stroke(.ryco.subtleStrong, lineWidth: 3)
      if let percent = use.percent {
        Circle()
          .inset(by: 2.25)
          .trim(from: 0, to: CGFloat(percent) / 100)
          .stroke(.ryco.foregroundMuted, style: StrokeStyle(lineWidth: 3, lineCap: .round))
          .rotationEffect(.degrees(-90))
      }
      Circle().fill(.ryco.screen).frame(width: 15, height: 15)
      if let percent = use.percent {
        Text("\(percent)")
          .font(.custom("DMSans-Medium", fixedSize: 8))
          .foregroundStyle(.ryco.foregroundMuted)
      }
    }
    .rycoIconArea(24)
  }
}

/// Sends, queues or stops, whichever applies.
private struct ComposerSendButton: View {
  let model: ComposerModel

  var body: some View {
    let isStop = model.button == .stop
    ComposerRoundButton(isStop: isStop, label: label, action: model.press)
      .disabled(!model.canPress)
      .accessibilityIdentifier("composer.\(isStop ? "stop" : "send")")
  }

  private var label: String {
    switch model.button {
    case .stop: "Stop generation"
    case .queue: "Queue follow-up"
    case .send, .steer: model.chat.state?.sending == true ? "Sending" : "Send message"
    }
  }
}

/// The round button at the end of a field that asks an agent something.
struct ComposerRoundButton: View {
  private static let size: CGFloat = 32

  let isStop: Bool
  let label: String
  let action: () -> Void
  @Environment(\.isEnabled) private var isEnabled

  var body: some View {
    Button(action: action) {
      Group {
        if isStop {
          RoundedRectangle(cornerRadius: 1.5).fill(.white).frame(width: 8, height: 8)
        } else {
          // The paper plane looks centered a little to the left and down.
          RycoSymbol("paperplane", size: 14, weight: .medium)
            .foregroundStyle(.ryco.primaryForeground)
            .offset(x: -0.07 * 14, y: 0.08 * 14)
        }
      }
      .frame(width: Self.size, height: Self.size)
      .background(isStop ? Color.ryco.stop : .ryco.primary.opacity(0.9), in: .circle)
      .contentShape(RycoTouchShape(.circle))
    }
    .buttonStyle(.rycoPress)
    .opacity(isEnabled ? 1 : 0.3)
    .accessibilityLabel(label)
  }
}
