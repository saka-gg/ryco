import Foundation

/// `KVService`: plain, non-secret client state, in the table expo-sqlite's
/// kv-store keeps (`src/Storage.ts`), which `apps/mobile/src/platform/kv.ts` uses.
public final class KeyValueStore: Sendable {
  private static let get = "SELECT value FROM storage WHERE key = ?;"
  private static let set =
    "INSERT INTO storage (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value;"
  private static let remove = "DELETE FROM storage WHERE key = ?;"

  /// Says `newInstallation` from the moment the file is made until `SecretStore` has dealt with
  /// what an earlier installation left. Written in the transaction that makes the file, so no
  /// other write can make a new store look like an old one.
  static let installationKey = "ryco.secrets.install.v1"
  static let newInstallation = "new"

  private let database: SQLiteDatabase

  init(path: String) {
    database = SQLiteDatabase(path: path) { connection in
      try connection.transaction {
        let version = try connection.first("PRAGMA user_version")?["user_version"]
        try connection.execute(
          "CREATE TABLE IF NOT EXISTS storage (key TEXT PRIMARY KEY NOT NULL, value TEXT);")
        // The library's version ladder has one step; a higher number is left alone.
        if version == .integer(0) {
          try connection.execute("PRAGMA user_version = 1")
          // Another writer may have made the table and not got to the version.
          if try connection.first("SELECT key FROM storage LIMIT 1") == nil {
            try connection.run(Self.set, [.text(Self.installationKey), .text(Self.newInstallation)])
          }
        }
      }
    }
  }

  public func getItem(_ key: String) async throws -> String? {
    try await database.perform { try Self.value(of: key, $0) }
  }

  public func setItem(_ key: String, _ value: String) async throws {
    try await database.run(Self.set, [.text(key), .text(value)])
  }

  public func removeItem(_ key: String) async throws {
    try await database.run(Self.remove, [.text(key)])
  }

  /// The synchronous half, for state that must be saved before the caller goes
  /// on (shared settings' clock, project copy records). Waits for calls before it.
  public func getItemSync(_ key: String) throws -> String? {
    try database.performSync { try Self.value(of: key, $0) }
  }

  public func setItemSync(_ key: String, _ value: String) throws {
    _ = try database.performSync { try $0.run(Self.set, [.text(key), .text(value)]) }
  }

  public func allKeys() async throws -> [String] {
    try await database.perform { try Self.keys($0) }
  }

  /// Deletes a cache namespace in one transaction (`removeMobileKeysWithPrefix`).
  public func removeKeys(withPrefix prefix: String) async throws {
    precondition(!prefix.isEmpty, "Missing storage prefix")
    try await database.transaction { connection in
      for key in try Self.keys(connection) where key.utf8.starts(with: prefix.utf8) {
        try connection.run(Self.remove, [.text(key)])
      }
    }
  }

  private static func value(of key: String, _ connection: SQLiteConnection) throws -> String? {
    guard case .text(let value) = try connection.first(get, [.text(key)])?["value"] else {
      return nil
    }
    return value
  }

  private static func keys(_ connection: SQLiteConnection) throws -> [String] {
    try connection.all("SELECT key FROM storage;").compactMap { row in
      if case .text(let key) = row["key"] { key } else { nil }
    }
  }
}
