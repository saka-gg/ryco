import Foundation
import Security

@testable import RycoPlatform
@testable import RycoPush

extension Data {
  init(hex: String) {
    var bytes: [UInt8] = []
    var rest = Substring(hex)
    while rest.count >= 2 {
      bytes.append(UInt8(rest.prefix(2), radix: 16)!)
      rest = rest.dropFirst(2)
    }
    precondition(rest.isEmpty)
    self.init(bytes)
  }

  var hex: String { map { String(format: "%02x", $0) }.joined() }
}

/// Generic-password items in memory, matched on every attribute of a query the
/// way the keychain does. It records each call.
final class FakeKeychain: KeychainBackend, @unchecked Sendable {
  struct Item {
    var attributes: [String: Any]

    func string(_ key: CFString) -> String? { attributes[key as String] as? String }
    func data(_ key: CFString) -> Data? { attributes[key as String] as? Data }
  }

  private let lock = NSLock()
  private var stored: [Item] = []
  private var recorded: [(name: String, query: [String: Any])] = []
  private var refusal: OSStatus?

  var items: [Item] { lock.withLock { stored } }
  var calls: [(name: String, query: [String: Any])] { lock.withLock { recorded } }

  /// Every call answers this status until it is nil again.
  var failure: OSStatus? {
    get { lock.withLock { refusal } }
    set { lock.withLock { refusal = newValue } }
  }

  func put(_ attributes: [CFString: Any]) {
    let item = Item(
      attributes: Dictionary(uniqueKeysWithValues: attributes.map { ($0 as String, $1) }))
    lock.withLock { stored.append(item) }
  }

  func add(_ attributes: [String: Any]) -> OSStatus {
    call("add", attributes) {
      let identity: [CFString] = [kSecAttrService, kSecAttrAccount, kSecAttrAccessGroup]
      let same = stored.contains { item in
        identity.allSatisfy { Self.equal(item.attributes[$0 as String], attributes[$0 as String]) }
      }
      if same { return errSecDuplicateItem }
      stored.append(Item(attributes: attributes))
      return errSecSuccess
    }
  }

  func read(_ query: [String: Any]) -> (status: OSStatus, data: Data?) {
    var data: Data?
    let status = call("read", query) {
      guard let index = matches(query).first else { return errSecItemNotFound }
      data = stored[index].data(kSecValueData)
      return errSecSuccess
    }
    return (status, data)
  }

  func update(_ query: [String: Any], _ attributes: [String: Any]) -> OSStatus {
    call("update", query) {
      let found = matches(query)
      for index in found { stored[index].attributes.merge(attributes) { _, new in new } }
      return found.isEmpty ? errSecItemNotFound : errSecSuccess
    }
  }

  func delete(_ query: [String: Any]) -> OSStatus {
    call("delete", query) {
      let found = matches(query)
      for index in found.reversed() { stored.remove(at: index) }
      return found.isEmpty ? errSecItemNotFound : errSecSuccess
    }
  }

  private func call(_ name: String, _ query: [String: Any], _ body: () -> OSStatus) -> OSStatus {
    lock.withLock {
      recorded.append((name, query))
      return refusal ?? body()
    }
  }

  private func matches(_ query: [String: Any]) -> [Int] {
    let request = [
      kSecMatchLimit as String, kSecReturnData as String,
      kSecUseDataProtectionKeychain as String,
    ]
    return stored.indices.filter { index in
      query.allSatisfy {
        request.contains($0.key) || Self.equal(stored[index].attributes[$0.key], $0.value)
      }
    }
  }

  /// `Data` and `String` never match each other, as in the keychain.
  private static func equal(_ left: Any?, _ right: Any?) -> Bool {
    switch (left, right) {
    case (nil, nil): true
    case (let left?, let right?): (left as AnyObject).isEqual(right)
    default: false
    }
  }
}

/// A folder that goes away with the test.
final class TemporaryFolder: Sendable {
  let url: URL

  init() throws {
    url = FileManager.default.temporaryDirectory.appending(path: "ryco-platform-\(UUID())")
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
  }

  deinit { try? FileManager.default.removeItem(at: url) }

  func path(_ name: String) -> String { url.appending(path: name).path(percentEncoded: false) }
}

/// The repository's own fixtures, read where they are: a copy could go stale.
enum RepositoryFixtures {
  static func e2ee(_ name: String, file: String = #filePath) throws -> [[String: Any]] {
    var root = URL(fileURLWithPath: file)
    for _ in 0..<7 { root.deleteLastPathComponent() }
    let url = root.appending(path: "packages/shared/fixtures/e2ee/v1/\(name).json")
    let document = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [String: Any]
    return document["cases"] as! [[String: Any]]
  }
}

extension [String: Any] {
  func object(_ key: String) -> [String: Any] { self[key] as! [String: Any] }
  func objects(_ key: String) -> [[String: Any]] { self[key] as! [[String: Any]] }
  func bytes(_ key: String) -> Data { Data(hex: object(key)["$bytes"] as! String) }
  func byteList(_ key: String) -> [Data] {
    objects(key).map { Data(hex: $0["$bytes"] as! String) }
  }
}
