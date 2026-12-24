import RycoPush
@preconcurrency import UserNotifications

/// The system runs this for every alert the Hub sends, also while the phone is locked and the app
/// is closed. `AlertContent` does the work.
final class NotificationService: UNNotificationServiceExtension {
  /// iOS calls the two methods on threads of its own; one of them delivers.
  private let delivery = Delivery()

  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    let content = request.content
    delivery.expect(contentHandler, fallback: AlertContent.generic(content))
    UNUserNotificationCenter.current().getNotificationSettings { [delivery] settings in
      let opened = AlertContent.fromMainBundle()?.opened(
        content, previewsAlways: settings.showPreviewsSetting == .always)
      delivery.deliver(opened)
    }
  }

  override func serviceExtensionTimeWillExpire() {
    delivery.deliver(nil)
  }
}

private final class Delivery: @unchecked Sendable {
  private let lock = NSLock()
  private var handler: ((UNNotificationContent) -> Void)?
  private var fallback = UNNotificationContent()

  func expect(
    _ handler: @escaping (UNNotificationContent) -> Void, fallback: UNNotificationContent
  ) {
    lock.withLock {
      self.handler = handler
      self.fallback = fallback
    }
  }

  /// The first call counts. Nil shows the Hub's generic text.
  func deliver(_ content: UNNotificationContent?) {
    let (handler, fallback) = lock.withLock {
      defer { self.handler = nil }
      return (self.handler, self.fallback)
    }
    handler?(content ?? fallback)
  }
}
