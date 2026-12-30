import Foundation
import Testing

@testable import RycoPlatform

@Suite struct StorageTests {
  private let folder: TemporaryFolder
  private var database: SQLiteDatabase { SQLiteDatabase(path: folder.path("test.db")) }

  init() throws { folder = try TemporaryFolder() }

  /// Puts a file expo-sqlite's own SQLite build wrote where the Expo app keeps it.
  private func install(_ fixture: String, as name: String) throws {
    let directory = folder.url.appending(path: "SQLite")
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let source = try #require(Bundle.module.url(forResource: "Fixtures", withExtension: nil))
    try FileManager.default.copyItem(
      at: source.appending(path: fixture), to: directory.appending(path: name))
  }

  @Test func filesAreWhereExpoSqliteKeepsThem() {
    let documents = URL.documentsDirectory.path(percentEncoded: false)
    #expect(
      AppDatabases().clientCache().path
        == documents.appending(documents.hasSuffix("/") ? "" : "/") + "SQLite/ryco-client-cache.db")
    #expect(AppDatabases.keyValueStoreName == "ExpoSQLiteStorage")
  }

  @Test func opensTheExpoAppsKeyValueStore() async throws {
    try install("expo-kv.sqlite", as: "ExpoSQLiteStorage")
    let store = AppDatabases(documentsDirectory: folder.url).keyValueStore()
    #expect(try await store.getItem("ryco.e2ee.install.v1") == "1")
    #expect(try await store.getItem("ryco.greeting") == "Grüß 👋")
    #expect(try await store.getItem("ryco.empty") == "")
    try await store.setItem("ryco.greeting", "Hi")
    #expect(try await store.getItem("ryco.greeting") == "Hi")
    #expect(try await store.allKeys().count == 3)
  }

  @Test func opensTheExpoAppsClientCacheWithItsUncheckpointedLog() async throws {
    try install("expo-cache.sqlite", as: "ryco-client-cache.db")
    try install("expo-cache.sqlite-wal", as: "ryco-client-cache.db-wal")
    let cache = AppDatabases(documentsDirectory: folder.url).clientCache()
    #expect(try await cache.first("PRAGMA journal_mode")?["journal_mode"] == .text("wal"))
    #expect(try await cache.first("PRAGMA synchronous")?["synchronous"] == .integer(2))
    let envelope = try #require(try await cache.first("SELECT * FROM environment_envelopes"))
    #expect(envelope["payload"] == .text(#"{"name":"Büro"}"#))
    #expect(envelope["updated_at"] == .integer(1_765_432_100_000))
    let thread = try await cache.first("SELECT payload_hash FROM environment_threads")
    #expect(thread?["payload_hash"] == .integer(-123_456_789))
    let body = try await cache.first("SELECT sequence FROM environment_thread_bodies")
    #expect(body?["sequence"] == .null)
    try await cache.run(
      "DELETE FROM environment_envelopes WHERE environment_id = ?", [.text("env-1")])
    #expect(try await cache.all("SELECT * FROM environment_envelopes").isEmpty)
  }

  @Test func aNewKeyValueStoreHasExposLayout() async throws {
    let databases = AppDatabases(documentsDirectory: folder.url)
    try await databases.keyValueStore().setItem("k", "v")
    let raw = SQLiteDatabase(path: folder.path("SQLite/ExpoSQLiteStorage"))
    #expect(try await raw.first("PRAGMA user_version")?["user_version"] == .integer(1))
    #expect(try await raw.first("PRAGMA journal_mode")?["journal_mode"] == .text("delete"))
    #expect(
      try await raw.first("SELECT sql FROM sqlite_master WHERE type = 'table'")?["sql"]
        == .text("CREATE TABLE storage (key TEXT PRIMARY KEY NOT NULL, value TEXT)"))
  }

  @Test func synchronousCallsAndPrefixRemoval() async throws {
    let store = AppDatabases(documentsDirectory: folder.url).keyValueStore()
    try store.setItemSync("cache.a", "1")
    try store.setItemSync("cache.b", "2")
    try store.setItemSync("cache%", "3")
    #expect(try store.getItemSync("cache.a") == "1")
    try await store.removeKeys(withPrefix: "cache.")
    #expect(Set(try await store.allKeys()) == [KeyValueStore.installationKey, "cache%"])
    try await store.removeItem("cache%")
    #expect(try store.getItemSync("cache%") == nil)
  }

  @Test func onlyTheCacheStaysOutOfBackups() async throws {
    let databases = AppDatabases(documentsDirectory: folder.url)
    try await databases.keyValueStore().setItem("k", "v")
    let cache = databases.clientCache()
    try await cache.execute("PRAGMA journal_mode = WAL; CREATE TABLE t (v)")
    func isExcluded(_ name: String) throws -> Bool? {
      try URL(fileURLWithPath: folder.path("SQLite/\(name)"))
        .resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup
    }
    for suffix in ["", "-wal", "-shm"] {
      #expect(try isExcluded("ryco-client-cache.db\(suffix)") == true)
    }
    #expect(try isExcluded("ExpoSQLiteStorage") == false)
    await cache.close()
  }

  @Test func aDamagedCacheStartsOver() async throws {
    let databases = AppDatabases(documentsDirectory: folder.url)
    let file = URL(fileURLWithPath: databases.clientCache().path)
    try FileManager.default.createDirectory(
      at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    // Not a database at all, and one that ends in the middle.
    try Data(repeating: 7, count: 9_000).write(to: file)
    let first = databases.clientCache()
    try await first.execute("CREATE TABLE t (v)")
    for _ in 0..<300 {
      try await first.run("INSERT INTO t VALUES (?)", [.text(String(repeating: "x", count: 900))])
    }
    await first.close()
    let whole = try Data(contentsOf: file)
    try (whole.prefix(4096) + Data(repeating: 9, count: whole.count - 4096)).write(to: file)
    let second = databases.clientCache()
    await #expect(throws: SQLiteError.self) { try await second.all("SELECT v FROM t") }
    try await second.execute("CREATE TABLE t (v)")
    #expect(try await second.all("SELECT v FROM t").isEmpty)
    await second.close()
  }

  @Test func onlyWhatCanBeFetchedAgainIsEverRemoved() async throws {
    let databases = AppDatabases(documentsDirectory: folder.url)
    let store = databases.keyValueStore()
    let file = URL(fileURLWithPath: folder.path("SQLite/ExpoSQLiteStorage"))
    try FileManager.default.createDirectory(
      at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    let damaged = Data(repeating: 7, count: 9_000)
    try damaged.write(to: file)
    await #expect(throws: (any Error).self) { try await store.setItem("k", "v") }
    #expect(try Data(contentsOf: file) == damaged)
  }

  @Test func everyKindOfValueSurvives() async throws {
    let database = database
    try await database.execute("CREATE TABLE t (v); CREATE TABLE u (v)")
    let values: [SQLiteValue] = [
      .null, .integer(.max), .real(0.5), .text(""), .text("a\0b"), .blob(Data()),
      .blob(Data([0, 1, 255])),
    ]
    for value in values {
      #expect(try await database.run("INSERT INTO t VALUES (?)", [value]).changes == 1)
    }
    #expect(try await database.all("SELECT v FROM t ORDER BY rowid").map { $0["v"] } == values)
    #expect(SQLiteValue(number: 3) == .integer(3))
    #expect(SQLiteValue(number: 3.5) == .real(3.5))
    #expect(SQLiteValue(number: 1e300) == .real(1e300))
  }

  @Test func aFailedTransactionLeavesNothing() async throws {
    struct Stop: Error {}
    let database = database
    try await database.execute("CREATE TABLE t (v INTEGER PRIMARY KEY)")
    await #expect(throws: Stop.self) {
      try await database.transaction { connection in
        try connection.run("INSERT INTO t VALUES (?)", [.integer(1)])
        throw Stop()
      }
    }
    #expect(try await database.all("SELECT * FROM t").isEmpty)
    // The TypeScript's way, statement by statement.
    try await database.execute("BEGIN")
    try await database.run("INSERT INTO t VALUES (1)")
    try await database.execute("COMMIT")
    await #expect(throws: SQLiteError.self) { try await database.run("INSERT INTO t VALUES (1)") }
    await database.close()
    #expect(try await database.all("SELECT * FROM t").count == 1)
  }

  @Test func mistakesAreErrors() async throws {
    let database = database
    await #expect(throws: SQLiteError.self) { try await database.run("SELECT ?") }
    await #expect(throws: SQLiteError.self) { try await database.run("SELECT 1; SELECT 2") }
    await #expect(throws: SQLiteError.self) { try await database.run("NOT SQL") }
    let unopenable = SQLiteDatabase(path: folder.url.path(percentEncoded: false))
    await #expect(throws: SQLiteError.self) { try await unopenable.execute("SELECT 1") }
  }

  @Test func callsRunInOrder() async throws {
    let database = database
    try await database.execute("CREATE TABLE t (v)")
    try await withThrowingTaskGroup(of: Void.self) { group in
      for index in 0..<200 {
        group.addTask {
          try await database.run("INSERT INTO t VALUES (?)", [.integer(Int64(index))])
        }
      }
      try await group.waitForAll()
    }
    #expect(try await database.first("SELECT count(*) AS n FROM t")?["n"] == .integer(200))
  }
}
