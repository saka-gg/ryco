import RycoDesign
import RycoRuntime
import SwiftUI

/// Something only the reader can do on the machine, such as signing in.
struct UserActionCard: View {
  let action: ThreadUserAction
  /// Opens the terminal it is about, from where that is not on screen.
  var showTerminal: ((_ terminalId: String) -> Void)?

  @Environment(ThreadActions.self) private var actions
  @Environment(Router.self) private var router
  @Environment(\.openURL) private var openURL
  @State private var copiedCode: String?

  /// The card's first button leads to the page or the terminal it is about.
  private var leadsElsewhere: Bool {
    action.openTab != nil || (action.show != nil && showTerminal != nil)
  }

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
        if let tab = action.openTab {
          // The page the agent stopped at: the reader signs in there, not in this app.
          Button(tab.label) {
            router.open(
              ThreadBrowserRoute(
                environmentId: actions.environmentId, threadId: actions.threadId, url: nil,
                tabId: tab.tabId))
          }
          .buttonStyle(.rycoDecision(isPrimary: true))
          .padding(.top, .ryco.x4)
          .accessibilityIdentifier("thread.user-action.open-tab")
        } else if let show = action.show, let showTerminal {
          Button(show.label) { showTerminal(show.terminalId) }
            .buttonStyle(.rycoDecision(isPrimary: true))
            .padding(.top, .ryco.x4)
            .accessibilityIdentifier("thread.user-action.show")
        }
        Button(action.sendingLabel ?? action.doneLabel) {
          actions.finishUserAction(action.id, done: true)
        }
        // What it is about comes first; Done is for afterwards.
        .buttonStyle(.rycoDecision(isPrimary: !leadsElsewhere))
        .padding(.top, leadsElsewhere ? .ryco.x2 : .ryco.x4)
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
        copyText(code)
        copiedCode = code
      } label: {
        Text(copiedCode == code ? "Copied" : "Copy").rycoFont(.footnote)
          .foregroundStyle(.ryco.accentStrong)
          .frame(minHeight: 44)
      }
      .buttonStyle(.rycoPress)
      .accessibilityLabel("Copy code \(code)")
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
        Text(link.url).rycoMono(.label).foregroundStyle(.ryco.foregroundMuted)
      }
      .multilineTextAlignment(.leading)
      .frame(minHeight: 44)
    }
    .buttonStyle(.rycoPress)
    .accessibilityLabel(["Open \(link.host)", link.warning].compactMap(\.self).joined(separator: ". "))
    .accessibilityAddTraits(.isLink)
  }
}
