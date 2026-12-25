import RycoPush
import RycoRuntime
import UserNotifications

/// iOS's notifications as the core asks for them.
struct SystemNotifications: UserNotifications {
  private var center: UNUserNotificationCenter { .current() }

  func isPermitted() async -> Bool {
    switch await center.notificationSettings().authorizationStatus {
    case .authorized, .provisional, .ephemeral: true
    case .notDetermined, .denied: false
    @unknown default: false
    }
  }

  func requestPermission() async throws -> Bool {
    try await center.requestAuthorization(options: [.alert, .badge, .sound])
  }

  func setCategories(_ categories: [HostNotificationCategory]) async {
    center.setNotificationCategories(Set(categories.map(Self.category)))
  }

  func present(_ alert: HostNotificationsPresentCall) async throws {
    let thread = AlertThread(
      environmentId: alert.environmentId, threadId: alert.threadId, kind: alert.kind,
      turnId: alert.turnId, requestId: alert.requestId)
    let content = UNMutableNotificationContent()
    content.title = alert.title
    content.subtitle = alert.subtitle ?? ""
    content.body = alert.body
    content.sound = alert.sound ? .default : nil
    content.categoryIdentifier = alert.categoryId
    content.threadIdentifier = thread.stack
    content.userInfo = thread.userInfo
    try await center.add(
      UNNotificationRequest(identifier: alert.id, content: content, trigger: nil))
  }

  func deviceToken() async throws -> String { try await RemoteRegistration.shared.currentToken() }
  func deviceTokenChanges() -> AsyncStream<Void> { changes }
  func setBadge(_ count: Int) async throws { try await center.setBadgeCount(count) }

  private let changes: AsyncStream<Void>

  @MainActor init() { changes = RemoteRegistration.shared.changes }

  static func category(_ category: HostNotificationCategory) -> UNNotificationCategory {
    UNNotificationCategory(
      identifier: category.id, actions: category.actions.map(action), intentIdentifiers: [])
  }

  private static func action(_ action: HostNotificationAction) -> UNNotificationAction {
    // Every button opens the app: only there is a machine reached.
    var options: UNNotificationActionOptions = [.foreground]
    if action.authenticationRequired { options.insert(.authenticationRequired) }
    if action.destructive { options.insert(.destructive) }
    guard let input = action.input else {
      return UNNotificationAction(identifier: action.id, title: action.title, options: options)
    }
    return UNTextInputNotificationAction(
      identifier: action.id, title: action.title, options: options,
      textInputButtonTitle: input.buttonTitle, textInputPlaceholder: input.placeholder)
  }
}

/// The push key, the badge counts and the excerpts, which the app shares with its extension.
struct SharedPushKeys: PushKeys {
  private enum Failure: LocalizedError {
    case unavailable, missing

    var errorDescription: String? {
      switch self {
      case .unavailable: "This build cannot receive background alerts."
      case .missing: "No push key exists."
      }
    }
  }

  private func store() throws -> PushKeyStore {
    guard let store = PushKeyStore.fromMainBundle() else { throw Failure.unavailable }
    return store
  }

  private func described(_ record: PushKeyRecord) throws -> HostPushKeyDescription {
    .init(publicKey: try record.publicKey(), enrollmentId: record.enrollmentId)
  }

  func ensure() async throws -> HostPushKeyDescription { try described(store().ensure()) }
  func read() async throws -> HostPushKeyDescription? { try store().read().map(described) }

  func setRegistration(enrollmentId: String, sound: Bool) async throws {
    let store = try store()
    guard var record = try store.read() else { throw Failure.missing }
    record.enrollmentId = enrollmentId
    record.sound = sound
    try store.write(record)
  }

  func delete() async throws {
    try store().delete()
    AlertExcerptStore.fromMainBundle()?.removeAll()
  }

  func excerpt(environmentId: String, threadId: String) async -> String? {
    AlertExcerptStore.fromMainBundle()?.read(environmentId: environmentId, threadId: threadId)
  }

  func removeExcerpt(environmentId: String, threadId: String) async {
    AlertExcerptStore.fromMainBundle()?.remove(environmentId: environmentId, threadId: threadId)
  }

  func setBadgeCounts(live: [String: Int], listed: [String]) async throws -> Int {
    guard let store = PushBadgeStore.fromMainBundle() else { throw Failure.unavailable }
    let total = try store.update(live: live, listed: listed)
    try await UNUserNotificationCenter.current().setBadgeCount(total)
    return total
  }

  func clearBadge() async throws {
    try PushBadgeStore.fromMainBundle()?.delete()
    try await UNUserNotificationCenter.current().setBadgeCount(0)
  }
}
