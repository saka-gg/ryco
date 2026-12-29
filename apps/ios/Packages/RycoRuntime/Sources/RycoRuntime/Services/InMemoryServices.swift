import CryptoKit
import Foundation
import Synchronization

/// Services that forget everything when the process ends: for tests, previews
/// and the app until the real ones are wired in.
extension PlatformServices {
  public static func inMemory(
    appPhase: any AppPhaseSource = CurrentValueSource(HostAppPhase.active),
    networkPath: any NetworkPathSource = CurrentValueSource(
      HostNetworkPathSignal(online: true, path: nil))
  ) -> PlatformServices {
    PlatformServices(
      storage: InMemoryKeyValueStorage(),
      secrets: InMemorySecretStorage(),
      deviceKey: InMemoryDeviceKeySigner(),
      deviceSecrets: InMemoryDeviceSecretStorage(),
      clientCache: UnavailableClientCache(),
      crashLog: InMemoryCrashLog(),
      authorizationBrowser: UnavailableAuthorizationBrowser(),
      passkeys: UnavailablePasskeys(),
      backgroundTime: NoBackgroundTime(),
      inflater: UnavailableInflater(),
      attachments: InMemoryAttachmentFiles(),
      notifications: NoNotifications(),
      pushKeys: UnavailablePushKeys(),
      liveActivities: NoLiveActivities(),
      widgets: NoWidgets(),
      appPhase: appPhase,
      networkPath: networkPath
    )
  }
}

public actor InMemoryKeyValueStorage: KeyValueStorage {
  private var values: [String: String]

  public init(_ values: [String: String] = [:]) {
    self.values = values
  }

  public func value(forKey key: String) -> String? { values[key] }
  public func setValue(_ value: String, forKey key: String) { values[key] = value }
  public func removeValue(forKey key: String) { values[key] = nil }
}

public actor InMemorySecretStorage: SecretStorage {
  private var secrets: [String: String] = [:]

  public init() {}

  public func secret(forKey key: String) -> String? { secrets[key] }
  public func setSecret(_ secret: String, forKey key: String) -> Bool {
    secrets[key] = secret
    return true
  }
  public func removeSecret(forKey key: String) { secrets[key] = nil }
}

public actor InMemoryDeviceSecretStorage: DeviceSecretStorage {
  private var secrets: [String: String] = [:]

  public init() {}

  public func secret(forKey key: String) -> String? { secrets[key] }
  public func setSecret(_ secret: String, forKey key: String) { secrets[key] = secret }
  public func removeSecret(forKey key: String) { secrets[key] = nil }
}

public struct InMemoryDeviceKeySigner: DeviceKeySigner {
  private let key = P256.Signing.PrivateKey()

  public init() {}

  public let isHardwareBacked = false
  public func publicKey() -> Data { key.publicKey.x963Representation }
  public func signature(for message: Data) throws -> Data {
    try key.signature(for: message).rawRepresentation
  }
}

/// A database that cannot be opened: the core then keeps nothing for the next start.
public struct UnavailableClientCache: ClientCacheDatabase {
  private struct Unavailable: Error {}

  public init() {}

  public func execute(_ sql: String) throws { throw Unavailable() }
  public func run(_ sql: String, _ parameters: [JSONValue]) throws { throw Unavailable() }
  public func all(_ sql: String, _ parameters: [JSONValue]) throws -> [[String: JSONValue]] {
    throw Unavailable()
  }
}

public actor InMemoryCrashLog: CrashLogStorage {
  private var text: String?

  public init() {}

  public func read() -> String? { text }
  public func write(_ text: String?) { self.text = text }
}

/// Holds files, but reaches no machine.
public actor InMemoryAttachmentFiles: AttachmentFiles {
  private var files: [String: Data] = [:]

  public init() {}

  public func read(_ reference: String) throws -> HostAttachmentsReadCall.Result {
    guard let data = files[reference] else { throw HostServiceError.unreadable }
    return .init(mimeType: "application/octet-stream", base64: data.base64EncodedString())
  }
  public func save(_ data: Data, name: String) -> String {
    let reference = "\(UUID().uuidString)/\(name)"
    files[reference] = data
    return reference
  }
  public func upload(
    _ upload: HostAttachmentsUploadCall, progress: @escaping @Sendable (Double) -> Void
  ) throws -> HostAttachmentsUploadCall.Result { throw URLError(.notConnectedToInternet) }
  public func keepOnly(_ references: [String]) {}
}

/// A person who allows none.
public struct NoNotifications: UserNotifications {
  public init() {}

  public func isPermitted() -> Bool { false }
  public func requestPermission() -> Bool { false }
  public func setCategories(_ categories: [HostNotificationCategory]) {}
  public func present(_ alert: HostNotificationsPresentCall) {}
  public func deviceToken() throws -> String { throw CocoaError(.featureUnsupported) }
  public func deviceTokenChanges() -> AsyncStream<Void> { AsyncStream { $0.finish() } }
  public func setBadge(_ count: Int) {}
}

/// A build without push, whose configuration says so: the core then never asks.
public struct UnavailablePushKeys: PushKeys {
  private struct Unavailable: LocalizedError {
    var errorDescription: String? { "This build cannot receive background alerts." }
  }

  public init() {}

  public func ensure() throws -> HostPushKeyDescription { throw Unavailable() }
  public func read() throws -> HostPushKeyDescription? { throw Unavailable() }
  public func setRegistration(enrollmentId: String, sound: Bool) throws { throw Unavailable() }
  public func delete() throws { throw Unavailable() }
  public func excerpt(environmentId: String, threadId: String) -> String? { nil }
  public func removeExcerpt(environmentId: String, threadId: String) {}
  public func setBadgeCounts(live: [String: Int], listed: [String]) throws -> Int {
    throw Unavailable()
  }
  public func clearBadge() throws { throw Unavailable() }
}

/// A phone whose owner allows no Live Activities.
public struct NoLiveActivities: LiveActivities {
  public init() {}

  public func cards() -> [HostLiveActivityCard] { [] }
  public func start(_ card: HostLiveActivityStartCall) throws -> String {
    throw CocoaError(.featureUnsupported)
  }
  public func update(_ card: HostLiveActivityUpdateCall) throws {
    throw CocoaError(.featureUnsupported)
  }
  public func end(_ card: HostLiveActivityEndCall) {}
  public func dismissAll(endedOnly: Bool) {}
  public func events() -> AsyncStream<LiveActivityEvent> {
    AsyncStream {
      $0.yield(.permission(.init(allowed: false)))
      $0.finish()
    }
  }
}

public struct NoWidgets: WidgetTimelines {
  public init() {}

  public func surfaces() -> HostWidgetsInstalledCall.Result { .init(kinds: [], hidesPreviews: false) }
  public func write(_ timeline: String, kind: String) {}
  public func clear(kind: String?) {}
}

/// Answers every request as a person who closed the sheet would.
public struct UnavailableAuthorizationBrowser: AuthorizationBrowser {
  public init() {}

  public func open(_ url: URL, callback: URL) -> HostAuthorizationBrowserOpenCall.Result {
    .init(outcome: .dismiss, url: nil)
  }
}

public struct UnavailablePasskeys: PasskeyAuthenticator {
  public init() {}

  public let isSupported = false
  public func authenticate(_ request: String) throws -> String {
    throw PasskeyFailure(code: "BadConfiguration")
  }
  public func register(_ request: String) throws -> String {
    throw PasskeyFailure(code: "BadConfiguration")
  }
}

/// A system that never grants background time.
public struct NoBackgroundTime: BackgroundTime {
  public init() {}

  public func hold() -> HostBackgroundStayEnd { .refused }
}

/// Fails every payload: nothing in memory talks to a relay.
public struct UnavailableInflater: RelayPayloadInflater {
  public init() {}

  public func inflateRaw(_ body: Data, maxOutputBytes: Int) throws -> Data {
    throw CocoaError(.featureUnsupported)
  }
}

/// A value anybody may set and any number of readers follow.
public final class CurrentValueSource<Value: Sendable & Equatable>: Sendable {
  private struct State {
    var value: Value
    var readers: [UUID: AsyncStream<Value>.Continuation] = [:]
  }

  private let state: Mutex<State>

  public init(_ value: Value) {
    state = Mutex(State(value: value))
  }

  public func set(_ value: Value) {
    state.withLock { state in
      guard state.value != value else { return }
      state.value = value
      for reader in state.readers.values { reader.yield(value) }
    }
  }

  public func values() -> AsyncStream<Value> {
    let (stream, continuation) = AsyncStream<Value>.makeStream()
    let id = UUID()
    continuation.onTermination = { [weak self] _ in
      self?.state.withLock { $0.readers[id] = nil }
    }
    state.withLock { state in
      state.readers[id] = continuation
      continuation.yield(state.value)
    }
    return stream
  }
}

extension CurrentValueSource: AppPhaseSource where Value == HostAppPhase {
  public func phases() -> AsyncStream<HostAppPhase> { values() }
}

extension CurrentValueSource: NetworkPathSource where Value == HostNetworkPathSignal {
  public func paths() -> AsyncStream<HostNetworkPathSignal> { values() }
}
