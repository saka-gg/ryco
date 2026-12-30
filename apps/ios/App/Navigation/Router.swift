import Observation
import RycoRuntime
import SwiftUI

/// A navigation stack: a tab's, or that of a sheet above it.
@MainActor @Observable final class Stage: Identifiable {
  /// The screen a sheet opened with; nil for a tab.
  let root: AnyRoute?
  var path: [AnyRoute] = []
  /// The sheet or full screen cover above this stack.
  var modal: Stage?
  /// Runs instead of closing, for the cross, a link and a notification alike: a form asks about
  /// what would be lost, and calls the closure it is given once the person lets that go. Its
  /// screen also keeps the sheet from being swiped away, with `interactiveDismissDisabled`.
  @ObservationIgnored var asksBeforeClosing: (@MainActor (@escaping Leave) -> Void)?

  typealias Leave = @MainActor () -> Void
  /// A card of the screen itself covers it, which shows the core's questions while it does.
  var hasCard = false
  /// What the link that opened this tab asked for, by name.
  fileprivate(set) var parameters: [String: String] = [:]
  /// Counts the links that opened this tab; two in a row may ask for the same.
  fileprivate(set) var linksOpened = 0
  @ObservationIgnored private var linksTaken = 0
  /// Counts taps on the tab that is already open at its first screen.
  fileprivate(set) var scrollsToTop = 0

  init(root: AnyRoute? = nil) { self.root = root }

  /// What a link asked for since the last call, so that each link is followed once. Watch
  /// `linksOpened` for the next one.
  func takeLink() -> [String: String]? {
    guard linksTaken != linksOpened else { return nil }
    linksTaken = linksOpened
    return parameters
  }
}

/// Where the app is, and the only way to go elsewhere. Screens read it from the
/// environment: `router.open(ProjectIssueRoute(...))`, or a `RouteLink`.
@MainActor @Observable final class Router {
  private(set) var tab = NavigationTab.chats
  /// A link led nowhere; the stack on top says so.
  var showsUnknownLink = false
  private let stages = Dictionary(
    uniqueKeysWithValues: NavigationTab.allCases.map { ($0, Stage()) })

  func stage(of tab: NavigationTab) -> Stage { stages[tab]! }

  var top: Stage {
    var stage = stage(of: tab)
    while let modal = stage.modal { stage = modal }
    return stage
  }

  var hasSheet: Bool { stage(of: tab).modal != nil }

  /// Whether a task or a chat is being written, on screen or below another sheet.
  var hasNewTask: Bool {
    var stage: Stage? = stage(of: tab)
    while let current = stage {
      if (current.path + [current.root].compactMap(\.self)).contains(where: { $0.name == .newTask }) {
        return true
      }
      stage = current.modal
    }
    return false
  }

  /// The chat on screen with nothing above it: its alerts have nothing to tell.
  var chatInFront: NotificationsChat? {
    ((top.path.last ?? top.root)?.route as? ThreadRoute).map {
      NotificationsChat(environmentId: $0.environmentId, threadId: $0.threadId)
    }
  }

  /// Whether a chat is open on any tab, also under other screens.
  func holdsChat(environmentId: String, threadId: String) -> Bool {
    stages.values.contains { tab in
      sequence(first: tab, next: \.modal).contains { stage in
        (stage.path + [stage.root].compactMap(\.self)).contains {
          let chat = $0.route as? ThreadRoute
          return chat?.environmentId == environmentId && chat?.threadId == threadId
        }
      }
    }
  }

  /// Shows a screen above the one on screen: pushed, or as a sheet, by the route table.
  func open(_ route: any AppRoute) {
    if type(of: route).isPlace { closeSheets { self.show(route) } } else { show(route) }
  }

  private func show(_ route: any AppRoute) {
    let isPlace = type(of: route).isPlace
    let route = AnyRoute(route)
    switch route.name.presentation {
    case .push:
      if isPlace, let last = top.path.last, last.name == route.name {
        if last != route { top.path[top.path.count - 1] = route }
      } else {
        top.path.append(route)
      }
    case .sheet, .fullScreen: top.modal = Stage(root: route)
    }
  }

  /// The same from anywhere, such as a link or a notification: closes the sheets first.
  func openOverSheets(_ route: any AppRoute) {
    closeSheets { self.open(route) }
  }

  /// Goes on once the sheets are closed. A form with something unsaved asks first, and when the
  /// person stays with it, nothing else happens.
  private func closeSheets(then goOn: @escaping Stage.Leave) {
    let bottom = stage(of: tab)
    let form = sequence(first: bottom, next: \.modal).first { $0.asksBeforeClosing != nil }
    guard let form, let ask = form.asksBeforeClosing else {
      bottom.modal = nil
      return goOn()
    }
    // Under another sheet nobody would see the question.
    form.modal = nil
    ask {
      form.asksBeforeClosing = nil
      bottom.modal = nil
      goOn()
    }
  }

  /// Goes back one screen, or closes the sheet from its first one.
  func close() {
    let top = top
    if !top.path.isEmpty {
      top.path.removeLast()
    } else {
      dismissModal(top)
    }
  }

  /// Goes back from this screen, if it is still the one on top: its work took a while.
  func close(_ name: NavigationRouteName) {
    let current = top
    if (current.path.last ?? current.root)?.name == name { close() }
  }

  /// Goes back to a screen under this one; opens it when it is not there.
  func goBack<Route: AppRoute>(to route: Route, where isIt: (Route) -> Bool) {
    let index = top.path.lastIndex { ($0.route as? Route).map(isIt) ?? false }
    if let index { top.path.removeSubrange((index + 1)...) } else { open(route) }
  }

  private func dismissModal(_ modal: Stage) {
    var stage = stage(of: tab)
    while let next = stage.modal {
      if next === modal { stage.modal = nil }
      stage = next
    }
  }

  /// A tap on the open tab goes back to its first screen, then to the top of that.
  func select(_ tapped: NavigationTab) {
    guard tapped == tab else {
      tab = tapped
      return
    }
    let stage = stage(of: tapped)
    if stage.path.isEmpty { stage.scrollsToTop += 1 } else { stage.path = [] }
  }

  func openTab(_ tab: NavigationTab, parameters: [String: String]) {
    closeSheets {
      self.tab = tab
      let stage = self.stage(of: tab)
      stage.path = []
      stage.parameters = parameters
      stage.linksOpened += 1
    }
  }

  /// Everything closed, as after the last machine was removed.
  func reset() {
    for stage in stages.values {
      stage.modal = nil
      stage.path = []
      stage.parameters = [:]
    }
    tab = .chats
  }
}

/// Opens a route from a row or a button.
struct RouteLink<Label: View>: View {
  private let route: any AppRoute
  private let label: Label

  @Environment(Router.self) private var router

  init(_ route: any AppRoute, @ViewBuilder label: () -> Label) {
    self.route = route
    self.label = label()
  }

  var body: some View {
    Button {
      router.open(route)
    } label: {
      label
    }
  }
}
