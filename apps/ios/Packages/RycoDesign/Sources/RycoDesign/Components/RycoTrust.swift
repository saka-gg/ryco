import SwiftUI

/// Something the reader must know and cannot wave away: it has no close button, and its text is
/// never cut. For what may pass, use ``RycoNotice``.
public struct RycoWarningCard: View {
  private let title: String?
  private let message: String
  private let actionTitle: String?
  private let action: () -> Void

  /// - Parameter actionTitle: a small outlined button under the text; nil leaves it out. It dims
  ///   with `.disabled`.
  public init(
    _ message: String, title: String? = nil, actionTitle: String? = nil,
    action: @escaping () -> Void = {}
  ) {
    self.title = title
    self.message = message
    self.actionTitle = actionTitle
    self.action = action
  }

  public var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      HStack(alignment: .firstTextBaseline, spacing: .ryco.x2_5) {
        RycoSymbol("exclamationmark.triangle", size: 16).foregroundStyle(.ryco.warning)
        VStack(alignment: .leading, spacing: .ryco.x1_5) {
          if let title { Text(title).rycoFont(.footnote, .bold) }
          Text(message).rycoFont(.footnote, leading: .relaxed)
        }
        .foregroundStyle(.ryco.foreground)
        .fixedSize(horizontal: false, vertical: true)
      }
      if let actionTitle {
        Button(action: action) {
          Text(actionTitle)
            .rycoFont(.label, .bold)
            .foregroundStyle(.ryco.warning)
            .padding(.horizontal, .ryco.x4)
            .padding(.vertical, .ryco.x2)
            .rycoSurface(.clear, border: .ryco.warningBorder, in: .capsule)
            .contentShape(RycoTouchShape(.rect))
        }
        .buttonStyle(.rycoPress)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.ryco.x4)
    .rycoSurface(.ryco.warningBg, border: .ryco.warningBorder)
  }
}

/// A number two people compare, in the groups it was made with. The groups wrap and are never
/// joined or split: their shape is part of what is compared.
public struct RycoCodeGroups: View {
  private let groups: [String]

  public init(_ groups: [String]) { self.groups = groups }

  public var body: some View {
    RycoFlow(spacing: .ryco.x2) {
      ForEach(Array(groups.enumerated()), id: \.offset) { _, group in
        Text(group)
          .tracking(0.8)
          .rycoMono(.body)
          .foregroundStyle(.ryco.foreground)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.ryco.x4)
    .rycoSurface(.ryco.card, border: .ryco.border)
    .accessibilityElement(children: .combine)
  }
}

/// A sentence the reader confirms before the next step appears.
public struct RycoAffirmation: View {
  @Environment(\.rycoLabels) private var words
  @Binding private var isOn: Bool
  private let sentence: String

  public init(_ sentence: String, isOn: Binding<Bool>) {
    self.sentence = sentence
    _isOn = isOn
  }

  public var body: some View {
    Button {
      isOn.toggle()
    } label: {
      HStack(alignment: .firstTextBaseline, spacing: .ryco.x3) {
        RycoSymbol(isOn ? "checkmark.circle.fill" : "circle", size: 18)
          .foregroundStyle(isOn ? .ryco.success : .ryco.iconMuted)
        Text(sentence)
          .rycoFont(.footnote, leading: .relaxed)
          .foregroundStyle(.ryco.foreground)
          .multilineTextAlignment(.leading)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
      .padding(.ryco.x4)
      .rycoSurface(.ryco.card, border: .ryco.border)
      .contentShape(.ryco(.card))
    }
    .buttonStyle(.rycoPress(opacity: 0.8))
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(sentence)
    .accessibilityValue(isOn ? (words["checked"] ?? "Checked") : (words["unchecked"] ?? "Not checked"))
    .accessibilityAddTraits(.isToggle)
    .accessibilityAction { isOn.toggle() }
  }
}
