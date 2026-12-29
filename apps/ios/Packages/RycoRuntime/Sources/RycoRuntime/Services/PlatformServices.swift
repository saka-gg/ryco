import Foundation

/// The platform the core runs on. Each protocol does the job of the interface
/// named in its comment, in `packages/client-runtime/src/platform/index.ts`;
/// `packages/mobile-core/src/host/services.ts` has the calls they answer.

/// `KVService`: preferences and saved records. Never a secret.
public protocol KeyValueStorage: Sendable {
  func value(forKey key: String) async throws -> String?
  func setValue(_ value: String, forKey key: String) async throws
  func removeValue(forKey key: String) async throws
}

/// `SecretKVService`: the Keychain.
public protocol SecretStorage: Sendable {
  func secret(forKey key: String) async throws -> String?
  /// False when the system refused to keep it; the caller then keeps nothing.
  func setSecret(_ secret: String, forKey key: String) async throws -> Bool
  func removeSecret(forKey key: String) async throws
}

/// The device's ES256 key, behind `DpopSignerService`.
public protocol DeviceKeySigner: Sendable {
  /// The public key (X9.63, uncompressed), made on first use.
  func publicKey() async throws -> Data
  /// Whether the private key lives in the Secure Enclave.
  var isHardwareBacked: Bool { get }
  /// Raw `r || s` over SHA-256 of `message`.
  func signature(for message: Data) async throws -> Data
}

/// `E2eeSecureStore`: the relay encryption's keys and trust records, which never
/// leave this device. It throws for whatever it could not do.
public protocol DeviceSecretStorage: Sendable {
  func secret(forKey key: String) async throws -> String?
  func setSecret(_ secret: String, forKey key: String) async throws
  func removeSecret(forKey key: String) async throws
}

/// The SQLite file of what the machines answered. The core owns its tables
/// (`persistence/snapshotDb.ts`) and drives its transactions, so nobody else may use the
/// connection. Values are text, numbers and null.
public protocol ClientCacheDatabase: Sendable {
  func execute(_ sql: String) async throws
  func run(_ sql: String, _ parameters: [JSONValue]) async throws
  /// Rows by column name.
  func all(_ sql: String, _ parameters: [JSONValue]) async throws -> [[String: JSONValue]]
}

/// The crashes this phone keeps, as text only the core reads (`features/settings/crashLog.ts`).
public protocol CrashLogStorage: Sendable {
  func read() async throws -> String?
  /// Nil removes it.
  func write(_ text: String?) async throws
}

/// `NativeAuthorizationService.openSystemBrowser`.
public protocol AuthorizationBrowser: Sendable {
  /// Cancelling the task closes the sheet.
  func open(_ url: URL, callback: URL) async throws -> HostAuthorizationBrowserOpenCall.Result
}

/// The system's passkey sheet. Requests and responses are the WebAuthn JSON of
/// `platform/passkeyTranscript.ts`. Cancelling the task closes the sheet.
public protocol PasskeyAuthenticator: Sendable {
  var isSupported: Bool { get }
  /// Throws a `PasskeyFailure` for what the core knows a message for.
  func authenticate(_ request: String) async throws -> String
  func register(_ request: String) async throws -> String
}

public struct PasskeyFailure: Error, Equatable {
  /// One of the codes `mapNativePasskeyError` knows.
  public var code: String

  public init(code: String) {
    self.code = code
  }
}

/// Background time for the Hub's connections.
public protocol BackgroundTime: Sendable {
  /// Returns once the time is over. Cancelling the task gives it back.
  func hold() async -> HostBackgroundStayEnd
}

/// Inflates relay payloads off the JavaScript thread, with the rules of
/// docs/relay-e2ee-protocol.md §4.6.
public protocol RelayPayloadInflater: Sendable {
  func inflateRaw(_ body: Data, maxOutputBytes: Int) async throws -> Data
}

/// `AttachmentFilesService` in `features/composer/attachmentFiles.ts`: copies of the files a
/// person attached, by a reference that outlives an update of the app.
public protocol AttachmentFiles: Sendable {
  func read(_ reference: String) async throws -> HostAttachmentsReadCall.Result
  /// Keeps bytes as if they had been picked. Returns the reference.
  func save(_ data: Data, name: String) async throws -> String
  /// Cancelled when the core gives the upload up.
  func upload(
    _ upload: HostAttachmentsUploadCall, progress: @escaping @Sendable (Double) -> Void
  ) async throws -> HostAttachmentsUploadCall.Result
  /// Deletes the files of earlier launches but these.
  func keepOnly(_ references: [String]) async throws
}

/// The phone's notifications, for `NotificationDevice` in `src/host/notificationDevice.ts`.
public protocol UserNotifications: Sendable {
  func isPermitted() async -> Bool
  /// Asks the person once; after that the system answers for them.
  func requestPermission() async throws -> Bool
  func setCategories(_ categories: [HostNotificationCategory]) async
  func present(_ alert: HostNotificationsPresentCall) async throws
  /// The APNs token, hex. Registers the app with APNs. Cancelling the task ends the wait.
  func deviceToken() async throws -> String
  /// The system gave the app another token than the one it had.
  func deviceTokenChanges() -> AsyncStream<Void>
  func setBadge(_ count: Int) async throws
}

/// The key alerts are sealed to, and what the app shares beside it with its notification service
/// extension. The private half never comes here.
public protocol PushKeys: Sendable {
  func ensure() async throws -> HostPushKeyDescription
  func read() async throws -> HostPushKeyDescription?
  /// Throws without a key.
  func setRegistration(enrollmentId: String, sound: Bool) async throws
  /// Also what alerts left on this phone.
  func delete() async throws
  func excerpt(environmentId: String, threadId: String) async -> String?
  func removeExcerpt(environmentId: String, threadId: String) async
  /// Writes these machines' counts over what alerts brought, forgets the machines not listed, and
  /// shows and returns the sum.
  func setBadgeCounts(live: [String: Int], listed: [String]) async throws -> Int
  func clearBadge() async throws
}

/// The card of the running agents on the Lock Screen and in the Dynamic Island. A state is the
/// core's JSON; times are epoch milliseconds.
public protocol LiveActivities: Sendable {
  /// The cards that still show work.
  func cards() async -> [HostLiveActivityCard]
  /// Returns the new card's id. One that gets no push token starts without.
  func start(_ card: HostLiveActivityStartCall) async throws -> String
  /// Throws for a card that is gone.
  func update(_ card: HostLiveActivityUpdateCall) async throws
  func end(_ card: HostLiveActivityEndCall) async throws
  func dismissAll(endedOnly: Bool) async
  /// The permission and the tokens there are, then every change. Asked once.
  func events() -> AsyncStream<LiveActivityEvent>
}

public enum LiveActivityEvent: Sendable {
  case permission(HostLiveActivityPermissionSignal)
  case token(HostLiveActivityTokenSignal)
  case startToken(HostLiveActivityStartTokenSignal)
}

/// What the app's widgets show, in files they share with the app.
public protocol WidgetTimelines: Sendable {
  /// The kinds on a Home or Lock Screen, and whether iOS hides previews of the app's alerts.
  func surfaces() async -> HostWidgetsInstalledCall.Result
  /// Replaces the file of a kind and has its widgets read it.
  func write(_ timeline: String, kind: String) async throws
  /// Nil clears every kind.
  func clear(kind: String?) async throws
}

/// The app half of `AppLifecycleService`.
public protocol AppPhaseSource: Sendable {
  /// The current phase first, then every change.
  func phases() -> AsyncStream<HostAppPhase>
}

/// The network half of `AppLifecycleService`.
public protocol NetworkPathSource: Sendable {
  /// The current path first, then every change.
  func paths() -> AsyncStream<HostNetworkPathSignal>
}

public struct PlatformServices: Sendable {
  public var storage: any KeyValueStorage
  public var secrets: any SecretStorage
  public var deviceKey: any DeviceKeySigner
  public var deviceSecrets: any DeviceSecretStorage
  public var clientCache: any ClientCacheDatabase
  public var crashLog: any CrashLogStorage
  public var authorizationBrowser: any AuthorizationBrowser
  public var passkeys: any PasskeyAuthenticator
  public var backgroundTime: any BackgroundTime
  public var inflater: any RelayPayloadInflater
  public var attachments: any AttachmentFiles
  public var notifications: any UserNotifications
  public var pushKeys: any PushKeys
  public var liveActivities: any LiveActivities
  public var widgets: any WidgetTimelines
  public var appPhase: any AppPhaseSource
  public var networkPath: any NetworkPathSource

  public init(
    storage: any KeyValueStorage,
    secrets: any SecretStorage,
    deviceKey: any DeviceKeySigner,
    deviceSecrets: any DeviceSecretStorage,
    clientCache: any ClientCacheDatabase,
    crashLog: any CrashLogStorage,
    authorizationBrowser: any AuthorizationBrowser,
    passkeys: any PasskeyAuthenticator,
    backgroundTime: any BackgroundTime,
    inflater: any RelayPayloadInflater,
    attachments: any AttachmentFiles,
    notifications: any UserNotifications,
    pushKeys: any PushKeys,
    liveActivities: any LiveActivities,
    widgets: any WidgetTimelines,
    appPhase: any AppPhaseSource,
    networkPath: any NetworkPathSource
  ) {
    self.storage = storage
    self.secrets = secrets
    self.deviceKey = deviceKey
    self.deviceSecrets = deviceSecrets
    self.clientCache = clientCache
    self.crashLog = crashLog
    self.authorizationBrowser = authorizationBrowser
    self.passkeys = passkeys
    self.backgroundTime = backgroundTime
    self.inflater = inflater
    self.attachments = attachments
    self.notifications = notifications
    self.pushKeys = pushKeys
    self.liveActivities = liveActivities
    self.widgets = widgets
    self.appPhase = appPhase
    self.networkPath = networkPath
  }
}
