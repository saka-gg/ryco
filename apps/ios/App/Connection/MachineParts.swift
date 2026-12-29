import RycoDesign
import RycoRuntime
import SwiftUI
import UniformTypeIdentifiers

/// The grouped rows of a machine's page.
struct MachineGroup<Content: View>: View {
  let title: String
  var footer: String?
  @ViewBuilder let content: Content

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(title)
        .rycoFont(size: 13, .medium)
        .foregroundStyle(.ryco.foregroundMuted)
        .accessibilityAddTraits(.isHeader)
        .padding(.horizontal, .ryco.pageInset)
        .padding(.top, 22)
        .padding(.bottom, 7)
      VStack(spacing: 0) {
        Group(subviews: content) { rows in
          ForEach(rows) { row in
            row.overlay(alignment: .top) {
              if row.id != rows.first?.id { MachineDivider(inset: 16) }
            }
          }
        }
      }
      .machineCard()
      if let footer { MachineFooter(footer) }
    }
  }
}

struct MachineFooter: View {
  let text: String

  init(_ text: String) { self.text = text }

  var body: some View {
    Text(text)
      .rycoFont(size: 12.5, lineHeight: 17.5)
      .foregroundStyle(.ryco.foregroundMuted)
      .padding(.top, .ryco.x2)
      .padding(.horizontal, .ryco.pageInset)
  }
}

struct MachineDivider: View {
  let inset: CGFloat

  var body: some View {
    Rectangle().fill(.ryco.subtleStrong).frame(height: 1).padding(.leading, inset)
  }
}

extension View {
  /// The borderless card of the machine screens.
  func machineCard() -> some View {
    background(.ryco.card)
      .clipShape(.ryco(.card))
      .padding(.horizontal, .ryco.listInset)
  }
}

/// A row that opens something, with its value and a chevron on the right.
struct MachinePageRow: View {
  let title: String
  var value: String?
  let action: () -> Void

  @Environment(\.isEnabled) private var isEnabled

  var body: some View {
    Button(action: action) {
      MachineRowLabel(title: title) {
        if let value { MachineValue(value) }
        RycoSymbol("chevron.right", size: 13, weight: .semibold)
          .foregroundStyle(.ryco.foregroundTertiary)
      }
      .opacity(isEnabled ? 1 : 0.4)
    }
    .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
  }
}

struct MachineRowLabel<Trailing: View>: View {
  let title: String
  @ViewBuilder let trailing: Trailing

  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    // Side by side, the largest text would break in the middle of words.
    let layout =
      textSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
      : AnyLayout(HStackLayout(spacing: .ryco.x3))
    layout {
      Text(title)
        .foregroundStyle(.ryco.foreground)
        .frame(maxWidth: .infinity, alignment: .leading)
      if textSize.isAccessibilitySize {
        HStack(spacing: .ryco.x3) { trailing }
      } else {
        trailing
      }
    }
    .rycoFont(size: 15.5)
    .padding(.vertical, textSize.isAccessibilitySize ? .ryco.x2 : 0)
    .padding(.leading, .ryco.x4)
    .padding(.trailing, .ryco.x3_5)
    .frame(minHeight: 48)
    .contentShape(.rect)
  }
}

struct MachineValue: View {
  let text: String

  @Environment(\.dynamicTypeSize) private var textSize

  init(_ text: String) { self.text = text }

  var body: some View {
    Text(text)
      .foregroundStyle(.ryco.foregroundMuted)
      .lineLimit(textSize.isAccessibilitySize ? 3 : 1)
      .frame(
        maxWidth: textSize.isAccessibilitySize ? .infinity : 190,
        alignment: textSize.isAccessibilitySize ? .leading : .trailing)
  }
}

/// Asks in the core's own words before something is taken away.
struct ConfirmationQuestion: ViewModifier {
  @Binding var question: ConnectionConfirmation?
  let confirmed: () -> Void

  func body(content: Content) -> some View {
    content.rycoAlert(
      question?.title ?? "",
      isPresented: Binding {
        question != nil
      } set: {
        if !$0 { question = nil }
      },
      presenting: question
    ) { question in
      Button(question.confirmLabel, role: .destructive, action: confirmed)
      Button("Cancel", role: .cancel) {}
    } message: { question in
      Text(question.message)
    }
  }
}

extension UIPasteboard {
  /// For a pairing link, a code, or a number that proves who a machine is: it stays on this device
  /// and is gone by the time a code has run out.
  func putPrivately(_ text: String, for lifetime: TimeInterval = 5 * 60) {
    setItems(
      [[UTType.utf8PlainText.identifier: text]],
      options: [.localOnly: true, .expirationDate: Date.now.addingTimeInterval(lifetime)])
  }
}

/// Copies a pairing link, code or address: a link and a code let whoever has them in.
@MainActor func copyText(
  _ text: String, to pasteboard: UIPasteboard = .general, for lifetime: TimeInterval = 5 * 60
) {
  pasteboard.putPrivately(text, for: lifetime)
  UINotificationFeedbackGenerator().notificationOccurred(.success)
}
