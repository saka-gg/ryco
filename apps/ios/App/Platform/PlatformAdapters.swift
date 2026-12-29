import CryptoKit
import Foundation
import RycoPlatform
import RycoRuntime

/// RycoPlatform's services as the protocols the core asks for. One line of
/// translation each: a rule belongs in RycoPlatform or in the core.
extension PlatformServices {
  @MainActor static func system() -> PlatformServices {
    let lifecycle = AppLifecycle()
    let keyValueStore = AppDatabases().keyValueStore()
    let deviceKey = DeviceKey()
    let secrets = SecretStore(keyValueStore: keyValueStore, deviceKey: deviceKey)
    return PlatformServices(
      storage: DatabaseStorage(store: keyValueStore),
      secrets: KeychainStorage(store: secrets),
      deviceKey: EnclaveSigner(key: deviceKey, secrets: secrets),
      deviceSecrets: EncryptionKeychain(store: E2eeSecureStore(keyValueStore: keyValueStore)),
      clientCache: ClientCache(database: AppDatabases().clientCache()),
      crashLog: StoredCrashLog(),
      authorizationBrowser: SystemAuthorizationBrowser(),
      passkeys: SystemPasskeys(),
      backgroundTime: SystemBackgroundTime(),
      inflater: ZlibInflater(),
      attachments: StoredAttachments(store: .shared),
      notifications: SystemNotifications(),
      pushKeys: SharedPushKeys(),
      liveActivities: AgentCards(),
      widgets: SharedWidgets(),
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

private struct EncryptionKeychain: DeviceSecretStorage {
  private struct UnknownKey: Error {}

  let store: E2eeSecureStore

  func secret(forKey key: String) async throws -> String? { try await store.get(known(key)) }
  func setSecret(_ secret: String, forKey key: String) async throws {
    try await store.set(known(key), secret)
  }
  func removeSecret(forKey key: String) async throws { try await store.remove(known(key)) }

  /// The store has to know every name, to destroy them all on a new installation.
  private func known(_ key: String) throws -> E2eeSecureStore.Key {
    guard let key = E2eeSecureStore.Key(rawValue: key) else { throw UnknownKey() }
    return key
  }
}

/// Fails without a Secure Enclave. Only the Hub asks for signatures.
private struct EnclaveSigner: DeviceKeySigner {
  let key: DeviceKey
  /// A new installation must not sign with the key of the one before.
  let secrets: SecretStore

  let isHardwareBacked = true
  func publicKey() async throws -> Data {
    try await secrets.settleInstallation()
    return try await key.ensureKey().publicKey
  }
  func signature(for message: Data) async throws -> Data {
    try await secrets.settleInstallation()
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

private struct StoredCrashLog: CrashLogStorage {
  private let file = CrashLogFile()

  func read() async throws -> String? { try await file.read() }
  func write(_ text: String?) async throws { try await file.write(text) }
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

private struct SystemPasskeys: PasskeyAuthenticator {
  private let ceremony: Task<PasskeyCeremony, Never>

  init() {
    ceremony = Task { @MainActor in PasskeyCeremony() }
  }

  /// iOS 18 always has them; a build without the associated domain fails with a code.
  let isSupported = true

  func authenticate(_ request: String) async throws -> String {
    try await answer(request) { try await ceremony.value.authenticate($0) }
  }

  func register(_ request: String) async throws -> String {
    try await answer(request) { try await ceremony.value.register($0) }
  }

  private func answer<Request: Decodable>(
    _ request: String, _ perform: (Request) async throws -> some Encodable
  ) async throws -> String {
    let request = try JSONDecoder().decode(Request.self, from: Data(request.utf8))
    do {
      return String(decoding: try JSONEncoder().encode(try await perform(request)), as: UTF8.self)
    } catch let error as PasskeyError {
      throw PasskeyFailure(code: error.rawValue)
    }
  }
}

private struct SystemBackgroundTime: BackgroundTime {
  func hold() async -> HostBackgroundStayEnd {
    let (time, over) = AsyncStream<Never>.makeStream()
    guard let stay = await BackgroundStay.begin(onExpiring: { over.finish() }) else {
      return .refused
    }
    // Ends when iOS takes the time back or the core cancels.
    for await _ in time {}
    stay.end()
    return stay.expiredByPlatform ? .expired : .released
  }
}

private struct ZlibInflater: RelayPayloadInflater {
  private let inflater = RelayInflater()

  func inflateRaw(_ body: Data, maxOutputBytes: Int) async throws -> Data {
    try await inflater.inflateRaw(body, maxOutputBytes: maxOutputBytes)
  }
}

extension AttachmentStore {
  /// One for the app: the composer puts files in, and the core reads and sends them.
  static let shared = AttachmentStore()
}

private struct StoredAttachments: AttachmentFiles {
  let store: AttachmentStore
  private let uploader = AttachmentUploader()

  init(store: AttachmentStore) { self.store = store }

  func read(_ reference: String) async throws -> HostAttachmentsReadCall.Result {
    let (data, mimeType) = try await store.read(reference)
    return .init(mimeType: mimeType, base64: data.base64EncodedString())
  }
  func save(_ data: Data, name: String) async throws -> String {
    try await store.add(data, name: name).reference
  }
  func upload(
    _ upload: HostAttachmentsUploadCall, progress: @escaping @Sendable (Double) -> Void
  ) async throws -> HostAttachmentsUploadCall.Result {
    guard let file = store.url(for: upload.reference), let url = URL(string: upload.url) else {
      throw AttachmentStoreError.unknownReference
    }
    let answer = try await uploader.upload(
      file, to: url, headers: upload.headers, progress: progress)
    return .init(status: answer.status, body: answer.body)
  }
  func keepOnly(_ references: [String]) async throws { try await store.keepOnly(references) }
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
