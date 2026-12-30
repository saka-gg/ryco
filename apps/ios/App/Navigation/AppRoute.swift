import Foundation
import RycoRuntime
import SwiftUI

/// One screen, with what it needs to open. Each has its own type, beside its
/// screen in the feature's directory, and one line in `RouteRegistry.swift`.
///
/// The stored properties carry the names of the link's parameters
/// (`packages/mobile-core/src/features/navigation/model/routeTable.ts`), so a
/// link decodes straight into the route. They are strings as the link has them;
/// optional where a link may leave them out. The core reads numbers and paths.
///
/// Without a `screen` the route shows a placeholder.
protocol AppRoute: Hashable, Codable, Sendable {
  associatedtype Screen: View = PlaceholderScreen

  static var name: NavigationRouteName { get }
  /// The navigation bar's title until the screen sets one with `navigationTitle`.
  static var title: String { get }
  /// A place to be, not a step on the way: opening it closes the sheets and
  /// replaces an open one of its kind instead of stacking on it.
  static var isPlace: Bool { get }
  @MainActor @ViewBuilder var screen: Screen { get }
}

extension AppRoute {
  static var title: String { "" }
  static var isPlace: Bool { false }
}

extension AppRoute where Screen == PlaceholderScreen {
  var screen: PlaceholderScreen { PlaceholderScreen(name: Self.name, title: Self.title) }
}

/// Any route, for a navigation path.
struct AnyRoute: Hashable, Sendable {
  let route: any AppRoute

  init(_ route: any AppRoute) { self.route = route }

  /// The route a link names; nil when the link lacks something the route needs.
  init?(name: NavigationRouteName, parameters: [String: String]) {
    func decode<Route: AppRoute>(_ type: Route.Type, from data: Data) -> Route? {
      try? JSONDecoder().decode(type, from: data)
    }
    guard let data = try? JSONEncoder().encode(parameters),
      let route = decode(name.route, from: data)
    else { return nil }
    self.init(route)
  }

  var name: NavigationRouteName { type(of: route).name }

  static func == (left: Self, right: Self) -> Bool {
    AnyHashable(left.route) == AnyHashable(right.route)
  }

  func hash(into hasher: inout Hasher) { hasher.combine(AnyHashable(route)) }
}
