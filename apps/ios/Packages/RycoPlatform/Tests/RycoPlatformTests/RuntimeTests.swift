import Foundation
import Testing
import os

@testable import RycoPlatform

/// The cases of `apps/mobile/modules/ryco-app-runtime/test/relayInflate.test.ts`.
@Suite struct RelayInflaterTests {
  private let text = Data(
    (0..<4000).map { "row \($0) \(String(repeating: "x", count: $0 % 37))" }
      .joined(separator: "\n").utf8)

  /// Foundation's `zlib` is raw DEFLATE.
  private func deflate(_ data: Data) throws -> Data {
    try (data as NSData).compressed(using: .zlib) as Data
  }

  private func inflate(_ body: Data, _ cap: Int = 1 << 20) async throws -> Data {
    try await RelayInflater().inflateRaw(body, maxOutputBytes: cap)
  }

  @Test func inflatesUpToTheCap() async throws {
    let body = try deflate(text)
    #expect(try await inflate(body) == text)
    #expect(try await inflate(body, text.count) == text)
    #expect(try await inflate((Data([9]) + body).dropFirst()) == text)
    #expect(try await inflate(Data([0x03, 0x00]), 16).isEmpty)
    let noise = Data((0..<70_000).map { UInt8(truncatingIfNeeded: ($0 &* 2_654_435_761) >> 24) })
    #expect(try await inflate(deflate(noise)) == noise)
  }

  @Test func refusesEverythingElse() async throws {
    let body = try deflate(text)
    let cases: [(Data, Int, RelayInflateError)] = [
      (body, text.count - 1, .exceedsCap),
      (body, -1, .exceedsCap),
      (body + [0], 1 << 20, .trailingBytes),
      (body + body, 1 << 20, .trailingBytes),
      (body.dropLast(5), 1 << 20, .endedBeforeStream),
      (Data(), 16, .endedBeforeStream),
      (Data([0x07, 0x00]), 16, .corrupt),
    ]
    for (body, cap, expected) in cases {
      await #expect(throws: expected) { try await inflate(body, cap) }
    }
  }
}

@Suite struct BackgroundStayTests {
  private final class FakeSystem: Sendable {
    struct State {
      var expire: (@Sendable () -> Void)?
      var ended: [Int] = []
      var expirations = 0
    }

    let state = OSAllocatedUnfairLock(initialState: State())

    func begin(task: Int? = 7, expiresAtOnce: Bool = false) -> BackgroundStay? {
      BackgroundStay.begin(
        name: "test",
        system: .init(
          begin: { _, expire in
            self.state.withLock { $0.expire = expire }
            if expiresAtOnce { expire() }
            return task
          },
          end: { task in self.state.withLock { $0.ended.append(task) } }
        ),
        onExpiring: { self.state.withLock { $0.expirations += 1 } })
    }

    func expire() { state.withLock { $0.expire }?() }
    var ended: [Int] { state.withLock { $0.ended } }
    var expirations: Int { state.withLock { $0.expirations } }
  }

  @Test func endsOnceAndNeverExpiresAfterwards() throws {
    let system = FakeSystem()
    let stay = try #require(system.begin())
    stay.end()
    stay.end()
    system.expire()
    #expect(system.ended == [7])
    #expect(system.expirations == 0)
    #expect(!stay.expiredByPlatform)
  }

  @Test func anExpiryIsReportedAndGivesTheTimeBack() throws {
    let system = FakeSystem()
    let stay = try #require(system.begin())
    system.expire()
    system.expire()
    #expect(stay.expiredByPlatform)
    #expect(system.expirations == 1)
    #expect(system.ended == [7])
  }

  @Test func anExpiryBeforeBeginReturnsStillGivesTheTimeBack() throws {
    let system = FakeSystem()
    let stay = system.begin(expiresAtOnce: true)
    #expect(stay?.expiredByPlatform == true)
    #expect(system.ended == [7])
  }

  @Test func refusedOrForgotten() {
    let system = FakeSystem()
    #expect(system.begin(task: nil) == nil)
    _ = system.begin()
    #expect(system.ended == [7])
  }
}

@MainActor @Suite struct AppIconTests {
  private final class Host: AppIconHost {
    var supportsAlternateIcons = true
    var alternateIconName: String?
    var sets = 0
    var failure: (any Error)?

    func setAlternateIconName(_ name: String?) async throws {
      sets += 1
      if let failure { throw failure }
      alternateIconName = name
    }
  }

  @Test func changesOnlyWhenDifferent() async throws {
    let host = Host()
    try await AppIcon.set("Dark", in: host)
    try await AppIcon.set("Dark", in: host)
    #expect(host.sets == 1)
    #expect(AppIcon.current(in: host) == "Dark")
    try await AppIcon.set(nil, in: host)
    #expect(AppIcon.current(in: host) == nil)
  }

  @Test func failures() async {
    let host = Host()
    host.failure = CocoaError(.fileNoSuchFile)
    await #expect(throws: AppIcon.Failure.self) { try await AppIcon.set("Dark", in: host) }
    host.supportsAlternateIcons = false
    await #expect(throws: AppIcon.Failure.unsupported) { try await AppIcon.set("Dark", in: host) }
  }
}

@Suite struct AppLifecycleTests {
  private let wifi = NetworkPath(online: true, kind: .wifi)
  private let cellular = NetworkPath(online: true, kind: .cellular)
  private let unknown = NetworkPath(online: true, kind: nil)
  private let offline = NetworkPath(online: false, kind: nil)

  @Test func foregroundRules() {
    var signals = LifecycleSignals(backgrounded: false)
    #expect(signals.becameActive() == [])
    #expect(signals.enteredBackground() == [.background])
    #expect(signals.enteredBackground() == [])
    #expect(signals.becameActive() == [.foreground, .resume])
  }

  @Test func networkRules() {
    var signals = LifecycleSignals(backgrounded: false)
    #expect(signals.networkChanged(to: wifi) == [])
    #expect(signals.networkChanged(to: wifi) == [])
    #expect(signals.networkChanged(to: cellular) == [.networkChanged])
    #expect(signals.networkChanged(to: unknown) == [])
    #expect(signals.networkChanged(to: wifi) == [])
    #expect(signals.networkChanged(to: offline) == [.offline])
    #expect(signals.networkChanged(to: offline) == [])
    #expect(signals.networkChanged(to: cellular) == [.online])
  }

  @Test func theKindFollowsExpoNetworksOrder() {
    #expect(NetworkPath(satisfied: true) { $0 == .wifi || $0 == .cellular } == wifi)
    #expect(NetworkPath(satisfied: true) { $0 == .other || $0 == .wifi } == unknown)
    #expect(NetworkPath(satisfied: false) { $0 == .wifi } == offline)
    #expect(NetworkPath(satisfied: true) { $0 == .wiredEthernet }.kind == .wiredEthernet)
  }

  @Test func aPathReaderStartsWithTheLastReading() async {
    var lifecycle: AppLifecycle? = AppLifecycle(backgrounded: false, watchesNetwork: false)
    lifecycle!.networkChanged(to: wifi)
    let paths = lifecycle!.networkPaths()
    lifecycle!.networkChanged(to: wifi)
    lifecycle!.networkChanged(to: offline)
    lifecycle = nil
    #expect(await paths.reduce(into: []) { $0.append($1) } == [wifi, offline])
  }

  @Test func everyStreamGetsEveryEventWithTheStateAlreadyChanged() async {
    var lifecycle: AppLifecycle? = AppLifecycle(backgrounded: false, watchesNetwork: false)
    let first = lifecycle!.events()
    let second = lifecycle!.events()
    #expect(lifecycle!.isForeground)
    #expect(lifecycle!.isOnline)
    lifecycle!.enteredBackground()
    #expect(!lifecycle!.isForeground)
    lifecycle!.networkChanged(to: offline)
    #expect(!lifecycle!.isOnline)
    lifecycle!.networkChanged(to: wifi)
    lifecycle!.becameActive()
    lifecycle = nil
    let expected: [AppLifecycleEvent] = [.background, .offline, .online, .foreground, .resume]
    #expect(await first.reduce(into: []) { $0.append($1) } == expected)
    #expect(await second.reduce(into: []) { $0.append($1) } == expected)
  }
}
