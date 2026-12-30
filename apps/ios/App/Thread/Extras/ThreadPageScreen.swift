import RycoDesign
import RycoRuntime
import SwiftUI

/// A page an agent published. It is another program's work: it runs in a browser that keeps
/// nothing, knows nothing of this app and goes nowhere by itself.
struct ThreadPageScreen: View {
  let page: ThreadOpened

  @Environment(RycoCore.self) private var core
  @Environment(ThreadActions.self) private var actions
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.dismiss) private var dismiss
  @Environment(\.openURL) private var openURL
  @State private var model = PageModel()
  @State private var attempt = 0
  @State private var shared: URL?

  var body: some View {
    NavigationStack {
      ZStack {
        if let content = model.content {
          PageView(
            html: content.html, theme: model.theme(isDark: colorScheme == .dark),
            outlet: model.outlet,
            onRequest: { model.said($0, tapped: true, open: openURL) },
            onReport: { model.said($0, tapped: false, open: openURL) },
            onCrash: model.giveUp
          )
          .ignoresSafeArea(edges: .bottom)
          .accessibilityIdentifier("thread.page")
        } else if let problem = model.problem {
          RycoEmptyState(
            actions.words.pageFailed, detail: problem, variant: .plain,
            actionTitle: actions.words.tryAgain
          ) { attempt += 1 }
        } else {
          ProgressView().tint(.ryco.spinner)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(Color.ryco.screen)
      .navigationTitle(page.attachment.name)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        RycoDismissButton(.close) { dismiss() }
        ToolbarItem(placement: .primaryAction) {
          Button(actions.words.shareOrSave, systemImage: "square.and.arrow.up") {
            Task { shared = await actions.readable(page.attachment, of: page.messageId) }
          }
          .tint(.ryco.icon)
          .accessibilityIdentifier("thread.page.share")
        }
      }
    }
    .threadShare($shared)
    .pageQuestion(of: model)
    .task(id: attempt) {
      await model.read(page, with: core, in: actions, isDark: colorScheme == .dark)
    }
  }
}
