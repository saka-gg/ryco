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

/// The SQLite file of what the machines answered. The core owns its tables
/// (`persistence/snapshotDb.ts`) and drives its transactions, so nobody else may use the
/// connection. Values are text, numbers and null.
public protocol ClientCacheDatabase: Sendable {
  func execute(_ sql: String) async throws
  func run(_ sql: String, _ parameters: [JSONValue]) async throws
  /// Rows by column name.
  func all(_ sql: String, _ parameters: [JSONValue]) async throws -> [[String: JSONValue]]
}

/// `NativeAuthorizationService.openSystemBrowser`.
public protocol AuthorizationBrowser: Sendable {
  func open(_ url: URL, callback: URL) async throws -> HostAuthorizationBrowserOpenCall.Result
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
  public var clientCache: any ClientCacheDatabase
  public var authorizationBrowser: any AuthorizationBrowser
  public var appPhase: any AppPhaseSource
  public var networkPath: any NetworkPathSource

  public init(
    storage: any KeyValueStorage,
    secrets: any SecretStorage,
    deviceKey: any DeviceKeySigner,
    clientCache: any ClientCacheDatabase,
    authorizationBrowser: any AuthorizationBrowser,
    appPhase: any AppPhaseSource,
    networkPath: any NetworkPathSource
  ) {
    self.storage = storage
    self.secrets = secrets
    self.deviceKey = deviceKey
    self.clientCache = clientCache
    self.authorizationBrowser = authorizationBrowser
    self.appPhase = appPhase
    self.networkPath = networkPath
  }
}
