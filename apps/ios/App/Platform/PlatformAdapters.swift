import CryptoKit
import Foundation
import RycoPlatform
import RycoRuntime

/// RycoPlatform's services as the protocols the core asks for. One line of
/// translation each: a rule belongs in RycoPlatform or in the core.
extension PlatformServices {
  @MainActor static func system() -> PlatformServices {
    let lifecycle = AppLifecycle()
    return PlatformServices(
      storage: DatabaseStorage(store: AppDatabases().keyValueStore()),
      secrets: KeychainStorage(store: SecretStore()),
      deviceKey: EnclaveSigner(key: DeviceKey()),
      clientCache: ClientCache(database: AppDatabases().clientCache()),
      authorizationBrowser: SystemAuthorizationBrowser(),
      appPhase: LifecycleSource(lifecycle: lifecycle),
      networkPath: LifecycleSource(lifecycle: lifecycle))
  }
}

private struct DatabaseStorage: KeyValueStorage {
  let store: KeyValueStore

  func value(forKey key: String) async throws -> String? { try await store.getItem(key) }
  func setValue(_ value: String, forKey key: String) async throws {
    try await store.setItem(key, value)
  }
  func removeValue(forKey key: String) async throws { try await store.removeItem(key) }
}

private struct KeychainStorage: SecretStorage {
  let store: SecretStore

  func secret(forKey key: String) async throws -> String? { try await store.get(key) }
  func setSecret(_ secret: String, forKey key: String) async throws -> Bool {
    await store.set(key, secret)
  }
  func removeSecret(forKey key: String) async throws { try await store.remove(key) }
}

/// Fails in the simulator, which has no Secure Enclave. Only Hub sign-in signs.
private struct EnclaveSigner: DeviceKeySigner {
  let key: DeviceKey

  let isHardwareBacked = true
  func publicKey() async throws -> Data { try await key.ensureKey().publicKey }
  func signature(for message: Data) async throws -> Data {
    let der = try await key.sign(message)
    return try P256.Signing.ECDSASignature(derRepresentation: der).rawRepresentation
  }
}

private struct ClientCache: ClientCacheDatabase {
  private struct NotStorable: Error {}

  let database: SQLiteDatabase

  func execute(_ sql: String) async throws { try await database.execute(sql) }
  func run(_ sql: String, _ parameters: [JSONValue]) async throws {
    _ = try await database.run(sql, try parameters.map(Self.stored))
  }
  func all(_ sql: String, _ parameters: [JSONValue]) async throws -> [[String: JSONValue]] {
    try await database.all(sql, try parameters.map(Self.stored)).map { row in
      Dictionary(
        try zip(row.columns, row.values).map { ($0, try Self.json($1)) },
        uniquingKeysWith: { _, last in last })
    }
  }

  private static func stored(_ value: JSONValue) throws -> SQLiteValue {
    switch value {
    case .null: .null
    case .number(let number): SQLiteValue(number: number)
    case .string(let text): .text(text)
    case .bool, .array, .object: throw NotStorable()
    }
  }

  private static func json(_ value: SQLiteValue) throws -> JSONValue {
    switch value {
    case .null: .null
    case .integer(let integer): .number(Double(integer))
    case .real(let real): .number(real)
    case .text(let text): .string(text)
    case .blob: throw NotStorable()
    }
  }
}

private struct SystemAuthorizationBrowser: AuthorizationBrowser {
  private let browser: Task<SystemBrowserSignIn, Never>

  init() {
    browser = Task { @MainActor in SystemBrowserSignIn() }
  }

  func open(
    _ url: URL, callback: URL
  ) async throws -> HostAuthorizationBrowserOpenCall.Result {
    let outcome = try await browser.value.open(
      authorizationURL: url.absoluteString, callbackURI: callback.absoluteString)
    return switch outcome {
    case .success(let url): .init(outcome: .success, url: url)
    case .cancel: .init(outcome: .cancel, url: nil)
    }
  }
}

/// Reports what happened; `createHostAppLifecycle` in the core decides what it means.
private struct LifecycleSource: AppPhaseSource, NetworkPathSource {
  let lifecycle: AppLifecycle

  func phases() -> AsyncStream<HostAppPhase> {
    let events = lifecycle.events()
    let first: HostAppPhase = lifecycle.isForeground ? .active : .background
    return AsyncStream { continuation in
      continuation.yield(first)
      let task = Task {
        for await event in events {
          switch event {
          case .foreground: continuation.yield(.active)
          case .background: continuation.yield(.background)
          case .resume, .online, .offline, .networkChanged: break
          }
        }
        continuation.finish()
      }
      continuation.onTermination = { _ in task.cancel() }
    }
  }

  func paths() -> AsyncStream<HostNetworkPathSignal> {
    let paths = lifecycle.networkPaths()
    return AsyncStream { continuation in
      let task = Task {
        for await path in paths {
          let kind: HostNetworkPathKind? =
            switch path.kind {
            case .wifi: .wifi
            case .cellular: .cellular
            case .wiredEthernet: .wired
            case nil: nil
            }
          continuation.yield(HostNetworkPathSignal(online: path.online, path: kind))
        }
        continuation.finish()
      }
      continuation.onTermination = { _ in task.cancel() }
    }
  }
}
