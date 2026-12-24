import RycoPush
import RycoRuntime
import UIKit
import UserNotifications

/// Hears what iOS has to say about notifications. It has to be there before the app has finished
/// launching: iOS hands over the tap that launched it only then.
final class AppDelegate: NSObject, UIApplicationDelegate {
  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    UNUserNotificationCenter.current().delegate = NotificationInbox.shared
    return true
  }

  func application(
    _ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data
  ) {
    RemoteRegistration.shared.finish(.success(token.map { String(format: "%02x", $0) }.joined()))
  }

  func application(
    _ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: any Error
  ) {
    RemoteRegistration.shared.finish(.failure(error))
  }
}

/// Passes notifications on to the core, which decides what shows and what a tap does.
@MainActor final class NotificationInbox: NSObject, @preconcurrency UNUserNotificationCenterDelegate
{
  static let shared = NotificationInbox()

  /// Whether a notification that arrives while the app is in front shows. Until somebody decides,
  /// all do: one too many is better than a missed one.
  var shows: ((NotificationsPresentationCommand) async -> Bool)?
  /// Takes the taps. What came before it was set is given to it at once.
  var onResponse: ((NotificationsRespondCommand) -> Void)? {
    didSet {
      guard let onResponse else { return }
      let waiting = waiting
      self.waiting = []
      for response in waiting { onResponse(response) }
    }
  }
  private var waiting: [NotificationsRespondCommand] = []

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler completionHandler:
      @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    let thread = AlertThread(userInfo: notification.request.content.userInfo)
    let question = NotificationsPresentationCommand(
      environmentId: thread?.environmentId, threadId: thread?.threadId,
      remote: notification.request.trigger is UNPushNotificationTrigger)
    Task {
      let shows = await shows?(question) ?? true
      completionHandler(shows ? [.banner, .list, .sound] : [])
    }
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    let notification = response.notification
    let (actionId, text) = (
      response.actionIdentifier, (response as? UNTextInputNotificationResponse)?.userText
    )
    Task {
      let settings = await center.notificationSettings()
      if let answer = Self.command(
        actionId: actionId, text: text, content: notification.request.content,
        // An alert's identifier is its chat's; the date tells one from the next.
        responseId: "\(notification.request.identifier) \(notification.date.timeIntervalSince1970)",
        previewsAlways: settings.showPreviewsSetting == .always)
      {
        if let onResponse { onResponse(answer) } else { waiting.append(answer) }
      }
      completionHandler()
    }
  }

  /// Nil for a notification that was swept away.
  static func command(
    actionId: String, text: String?, content: UNNotificationContent, responseId: String,
    previewsAlways: Bool
  ) -> NotificationsRespondCommand? {
    guard actionId != UNNotificationDismissActionIdentifier else { return nil }
    let thread = AlertThread(userInfo: content.userInfo)
    return NotificationsRespondCommand(
      environmentId: thread?.environmentId, threadId: thread?.threadId, responseId: responseId,
      actionId: actionId == UNNotificationDefaultActionIdentifier ? nil : actionId, text: text,
      turnId: thread?.turnId, requestId: thread?.requestId,
      shown: NotificationsShownText(
        title: content.title, body: content.body, previewsAlways: previewsAlways))
  }
}

/// The app's registration with APNs.
@MainActor final class RemoteRegistration {
  static let shared = RemoteRegistration { UIApplication.shared.registerForRemoteNotifications() }

  /// Yields when iOS replaces a token the core already has.
  nonisolated let changes: AsyncStream<Void>
  private let changed: AsyncStream<Void>.Continuation
  private let register: () -> Void
  private var waiting: [UUID: CheckedContinuation<String, any Error>] = [:]
  private var token: String?

  init(register: @escaping () -> Void) {
    self.register = register
    (changes, changed) = AsyncStream.makeStream(bufferingPolicy: .bufferingNewest(1))
  }

  /// Asks every time: iOS answers with the token of now.
  func currentToken() async throws -> String {
    let id = UUID()
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        guard !Task.isCancelled else { return continuation.resume(throwing: CancellationError()) }
        waiting[id] = continuation
        register()
      }
    } onCancel: {
      Task { @MainActor in
        self.waiting.removeValue(forKey: id)?.resume(throwing: CancellationError())
      }
    }
  }

  func finish(_ result: Result<String, any Error>) {
    let asked = waiting.values
    waiting = [:]
    if case .success(let new) = result {
      // Whoever asked learns it from the answer.
      if asked.isEmpty, let token, token != new { changed.yield() }
      token = new
    }
    for continuation in asked { continuation.resume(with: result) }
  }
}
