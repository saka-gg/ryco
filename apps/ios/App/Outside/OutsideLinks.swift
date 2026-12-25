import RycoRuntime
import UIKit

/// Ways into the app that are no links: a quick action of its icon, and Shortcuts. Each becomes a
/// link of this app, so the core decides where it leads, as for any other.
@MainActor final class OutsideLinks {
  static let shared = OutsideLinks()

  /// Takes the links. What came before it was set is given to it at once.
  var onOpen: ((URL) -> Void)? {
    didSet {
      guard let onOpen else { return }
      let waiting = waiting
      self.waiting = []
      for url in waiting { onOpen(url) }
    }
  }
  private var waiting: [URL] = []

  /// - Parameter path: one of the route table, without the scheme.
  func open(_ path: String) {
    guard let scheme = Bundle.main.object(forInfoDictionaryKey: "RycoURLScheme") as? String,
      let url = URL(string: "\(scheme)://\(path)")
    else { return }
    if let onOpen { onOpen(url) } else { waiting.append(url) }
  }

  @discardableResult
  fileprivate func open(_ item: UIApplicationShortcutItem) -> Bool {
    guard let path = item.userInfo?["path"] as? String else { return false }
    open(path)
    return true
  }
}

extension AppDelegate {
  /// Quick actions go to the scene: the one that started the app is only here.
  @objc(application:configurationForConnectingSceneSession:options:)
  func application(
    _ application: UIApplication, configurationForConnecting session: UISceneSession,
    options: UIScene.ConnectionOptions
  ) -> UISceneConfiguration {
    if let item = options.shortcutItem { OutsideLinks.shared.open(item) }
    let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
    configuration.delegateClass = QuickActionSceneDelegate.self
    return configuration
  }
}

final class QuickActionSceneDelegate: NSObject, UIWindowSceneDelegate {
  func windowScene(
    _ windowScene: UIWindowScene, performActionFor item: UIApplicationShortcutItem,
    completionHandler: @escaping (Bool) -> Void
  ) {
    completionHandler(OutsideLinks.shared.open(item))
  }
}
