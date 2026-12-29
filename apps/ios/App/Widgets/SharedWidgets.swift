import Foundation
import RycoGlance
import RycoRuntime
import UserNotifications
import WidgetKit

/// The files behind the widgets, as the core writes and clears them.
struct SharedWidgets: WidgetTimelines {
  private struct Unavailable: LocalizedError {
    var errorDescription: String? { "This build has no widgets." }
  }

  func surfaces() async -> HostWidgetsInstalledCall.Result {
    async let kinds = Self.installedKinds()
    let settings = await UNUserNotificationCenter.current().notificationSettings()
    return .init(kinds: await kinds, hidesPreviews: settings.showPreviewsSetting == .never)
  }

  /// Nil when iOS does not say.
  private static func installedKinds() async -> [String]? {
    await withCheckedContinuation { continuation in
      WidgetCenter.shared.getCurrentConfigurations { result in
        let kinds = (try? result.get()).map { Set($0.map(\.kind)).sorted() }
        continuation.resume(returning: kinds)
      }
    }
  }

  func write(_ timeline: String, kind: String) async throws {
    guard let store = GlanceStore.fromMainBundle() else { throw Unavailable() }
    try store.write(Data(timeline.utf8), kind: kind)
    WidgetCenter.shared.reloadTimelines(ofKind: kind)
  }

  func clear(kind: String?) async throws {
    // A build without the group never wrote anything.
    guard let store = GlanceStore.fromMainBundle() else { return }
    if let kind {
      try store.remove(kind: kind)
      WidgetCenter.shared.reloadTimelines(ofKind: kind)
    } else {
      try store.removeAll()
      WidgetCenter.shared.reloadAllTimelines()
    }
  }
}
