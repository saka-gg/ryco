import RycoDesign
import RycoRuntime
import SwiftUI

/// Something only the reader can do on the machine, such as signing in.
struct UserActionCard: View {
  let action: ThreadUserAction

  @Environment(ThreadActions.self) private var actions
  @Environment(\.openURL) private var openURL
  @State private var copiedCode: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      CardTitle(action.title, color: .ryco.accentStrong)
      Text(action.message).rycoFont(.body).padding(.top, .ryco.x2)
      if !action.codes.isEmpty || !action.links.isEmpty {
        VStack(alignment: .leading, spacing: .ryco.x2) {
          ForEach(action.codes, id: \.self) { code($0) }
          ForEach(action.links, id: \.url) { link($0) }
        }
        .padding(.top, .ryco.x3)
      }
      ForEach(action.hints, id: \.self) { hint in
        Text(hint).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
          .padding(.top, .ryco.x2)
      }
      if let outcome = action.outcome {
        Text(outcome).rycoFont(.footnote, .medium).padding(.top, .ryco.x3)
          .accessibilityIdentifier("thread.user-action.outcome")
      } else {
        Button(action.sendingLabel ?? action.doneLabel) {
          actions.finishUserAction(action.id, done: true)
        }
        .buttonStyle(.rycoDecision(isPrimary: true))
        .padding(.top, .ryco.x4)
        .disabled(!action.canAnswer)
        .accessibilityIdentifier("thread.user-action.done")
        CardPlainButton(action.declineLabel) { actions.finishUserAction(action.id, done: false) }
          .disabled(!action.canAnswer)
      }
      if let reason = action.disabledReason, action.outcome == nil {
        Text(reason).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
          .padding(.top, .ryco.x2)
      }
      CardError(text: action.error)
    }
    .rycoPromptCard(.accent)
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x1_5)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("thread.user-action")
  }

  private func code(_ code: String) -> some View {
    HStack(spacing: .ryco.x3) {
      Text(code).kerning(1.6).rycoMono(.body).textSelection(.enabled)
      Button {
        UIPasteboard.general.string = code
        copiedCode = code
      } label: {
        Text(copiedCode == code ? "Copied" : "Copy").rycoFont(.footnote)
          .foregroundStyle(.ryco.accentStrong)
          .frame(minHeight: 44)
      }
      .buttonStyle(.rycoPress)
      .accessibilityLabel("Copy code \(code)")
      .sensoryFeedback(.success, trigger: copiedCode)
    }
  }

  /// The real host first, as the machine read it: the printed link can dress another host up.
  private func link(_ link: ThreadActionLink) -> some View {
    Button { if let url = URL(string: link.url) { openURL(url) } } label: {
      VStack(alignment: .leading, spacing: 0) {
        Text("Open \(link.host)").rycoFont(.footnote, .bold).foregroundStyle(.ryco.accentStrong)
        if let warning = link.warning {
          Text(warning).rycoFont(.label).foregroundStyle(.ryco.warning)
        }
        Text(link.url).rycoMono(.label).foregroundStyle(.ryco.foregroundMuted).lineLimit(1)
      }
      .multilineTextAlignment(.leading)
      .frame(minHeight: 44)
    }
    .buttonStyle(.rycoPress)
    .accessibilityLabel(["Open \(link.host)", link.warning].compactMap(\.self).joined(separator: ". "))
    .accessibilityAddTraits(.isLink)
  }
}
