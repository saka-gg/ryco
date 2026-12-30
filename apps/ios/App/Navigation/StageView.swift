import RycoDesign
import RycoRuntime
import SwiftUI

/// A stage's navigation stack and whatever is presented above it.
struct StageView<Root: View>: View {
  @Environment(\.navigationTexts) private var texts
  @Bindable var stage: Stage
  @ViewBuilder let root: Root

  @Environment(AppModel.self) private var model
  @Environment(Router.self) private var router

  var body: some View {
    NavigationStack(path: $stage.path) {
      root.navigationDestination(for: AnyRoute.self) { route in
        RouteScreen(route: route)
          // A pushed screen has the whole height, as in the Expo app.
          .toolbarVisibility(.hidden, for: .tabBar)
      }
    }
    .environment(stage)
    .background {
      // Not before this phone may enter the workspace.
      if router.top === stage, model.gate.state?.status == .unlocked {
        HardwareShortcuts(topic: router.shortcuts)
      }
    }
    // Here and not at the root, which could not show it above a sheet.
    .rycoAlert(texts.unknownLink, isPresented: unknownLink) {}
    .composerQuestionAlert(on: stage)
    .sheet(item: modal { $0 != .fullScreen }) { ModalView(stage: $0) }
    .fullScreenCover(item: modal { $0 == .fullScreen }) { ModalView(stage: $0) }
  }

  private var unknownLink: Binding<Bool> {
    Binding {
      router.showsUnknownLink && router.top === stage
    } set: {
      if !$0 { router.showsUnknownLink = false }
    }
  }

  private func modal(_ matches: @escaping (RoutePresentation) -> Bool) -> Binding<Stage?> {
    Binding {
      guard let modal = stage.modal, let root = modal.root, matches(root.name.presentation)
      else { return nil }
      return modal
    } set: {
      if $0 == nil { stage.modal = nil }
    }
  }
}

private struct ModalView: View {
  let stage: Stage

  @Environment(\.dismiss) private var dismiss

  var body: some View {
    if let root = stage.root {
      StageView(stage: stage) {
        RouteScreen(route: root)
          .toolbar {
            RycoDismissButton {
              if let ask = stage.asksBeforeClosing { ask() } else { dismiss() }
            }
          }
      }
      .modifier(Detents(presentation: root.name.presentation))
    }
  }
}

private struct Detents: ViewModifier {
  let presentation: RoutePresentation

  @Environment(\.dynamicTypeSize) private var textSize

  func body(content: Content) -> some View {
    if case .sheet(let detents) = presentation {
      content
        // Half a screen has room for one row of the largest text.
        .presentationDetents(
          Set((textSize.isAccessibilitySize ? detents.suffix(1) : detents[...]).map { .fraction($0) }))
        .presentationDragIndicator(.visible)
    } else {
      content
    }
  }
}

/// A route's screen with what every screen has: the background and the bar.
private struct RouteScreen: View {
  @Environment(\.navigationTexts) private var texts
  let route: AnyRoute

  var body: some View {
    content(route.route)
      .navigationBarTitleDisplayMode(.inline)
      .toolbarBackgroundVisibility(
        route.name.hasSolidBar ? .visible : .automatic, for: .navigationBar
      )
      .screenBackground()
  }

  private func content<Route: AppRoute>(_ route: Route) -> AnyView {
    // The title goes on a view around the screen, whose own title wins.
    AnyView(route.screen.navigationTitle(texts.routes[Route.name.rawValue] ?? Route.title))
  }
}

extension View {
  /// Ryco's background behind the whole screen, lists included.
  func screenBackground() -> some View {
    scrollContentBackground(.hidden)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(Color.ryco.screen.ignoresSafeArea())
  }
}

/// Stands in for a screen nobody has built yet.
struct PlaceholderScreen: View {
  @Environment(\.navigationTexts) private var texts
  let name: NavigationRouteName
  let title: String

  var body: some View {
    RycoEmptyState(
      texts.routes[name.rawValue] ?? (title.isEmpty ? texts.placeholder : title), detail: texts.placeholderDetail,
      variant: .plain
    )
    .frame(maxHeight: .infinity)
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("shell.placeholder")
  }
}
