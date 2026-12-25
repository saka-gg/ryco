import CryptoKit
import Foundation
import UserNotifications

/// What the notification service extension does with an alert (`docs/push-alerts.md`).
///
/// The Hub sends every alert with the same generic text and a payload sealed to this phone's push
/// key. This opens it with the key the app keeps in the shared keychain group. On any failure the
/// generic text stays, without any data the Hub put beside it, and a tap just opens the app.
public struct AlertContent: Sendable {
  let key: PushKeyStore
  let badge: PushBadgeStore
  let excerpts: AlertExcerptStore?

  package init(key: PushKeyStore, badge: PushBadgeStore, excerpts: AlertExcerptStore?) {
    self.key = key
    self.badge = badge
    self.excerpts = excerpts
  }

  /// Nil when the build is not signed for the shared group.
  public static func fromMainBundle() -> AlertContent? {
    guard let key = PushKeyStore.fromMainBundle(), let badge = PushBadgeStore.fromMainBundle()
    else { return nil }
    return AlertContent(key: key, badge: badge, excerpts: .fromMainBundle())
  }

  /// The Hub's generic text with nothing the app would act on.
  public static func generic(_ content: UNNotificationContent) -> UNMutableNotificationContent {
    let generic = UNMutableNotificationContent()
    generic.title = content.title
    generic.body = content.body
    generic.sound = content.sound
    return generic
  }

  /// The alert as the machine wrote it, or nil when it does not open.
  /// - Parameter previewsAlways: whether iOS shows an alert's text wherever it appears.
  public func opened(
    _ content: UNNotificationContent, previewsAlways: Bool, now: Date = Date()
  ) -> UNMutableNotificationContent? {
    guard let record = try? key.read(),
      let privateKey = try? Curve25519.KeyAgreement.PrivateKey(
        rawRepresentation: record.privateKey),
      let alert = PushAlertOpener.alert(
        userInfo: content.userInfo, privateKey: privateKey,
        storedEnrollmentId: record.enrollmentId, now: now)
    else { return nil }
    let thread = alert.thread
    let shown = UNMutableNotificationContent()
    shown.title = alert.title
    if let excerpt = alert.excerpt {
      shown.subtitle = alert.chatTitle
      shown.body = excerpt.line
      if let record = alert.excerptRecord {
        try? excerpts?.write(
          record, environmentId: thread.environmentId, threadId: thread.threadId)
      }
    } else {
      shown.body = alert.chatTitle
    }
    shown.threadIdentifier = thread.stack
    shown.categoryIdentifier = alert.category(previewsAlways: previewsAlways)
    shown.sound = record.sound ? content.sound ?? .default : nil
    shown.userInfo = thread.userInfo
    if let count = alert.badgeCount {
      let next = PushAlertOpener.badge(
        counts: badge.read(), environmentId: thread.environmentId, count: count)
      try? badge.write(next.counts)
      shown.badge = NSNumber(value: next.total)
    }
    return shown
  }
}
