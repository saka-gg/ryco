import Foundation
import Network
import os

#if os(iOS)
  import UIKit
#endif

/// `AppLifecycleEvent`, with the runtime's names as raw values.
public enum AppLifecycleEvent: String, Sendable {
  case background
  case foreground
  case networkChanged = "network-changed"
  case offline
  case online
  case resume
}

/// `AppLifecycleService`: foreground, connectivity and resume signals, by the
/// rules of `apps/mobile/src/platform/appLifecycle.ts`. Make one per app.
///
/// `isForeground` and `isOnline` already have their new value when the event
/// that announces it arrives.
public final class AppLifecycle: Sendable {
  private struct State {
    var signals: LifecycleSignals
    var subscribers: [UUID: AsyncStream<AppLifecycleEvent>.Continuation] = [:]
    var path = NetworkPath(online: true, kind: nil)
    var pathReaders: [UUID: AsyncStream<NetworkPath>.Continuation] = [:]
    var monitor: NWPathMonitor?
    /// Counts monitors, so a replaced one's late updates can be told apart.
    var monitorGeneration = 0
  }

  private let state: OSAllocatedUnfairLock<State>
  private let observers = NotificationObservers()
  private let watchesNetwork: Bool

  #if os(iOS)
    @MainActor public convenience init() {
      self.init(backgrounded: UIApplication.shared.applicationState == .background)
      observers.onMain(UIApplication.didEnterBackgroundNotification) { [weak self] _ in
        self?.enteredBackground()
      }
      observers.onMain(UIApplication.didBecomeActiveNotification) { [weak self] _ in
        self?.becameActive()
      }
    }
  #endif

  init(backgrounded: Bool, watchesNetwork: Bool = true) {
    state = OSAllocatedUnfairLock(
      uncheckedState: State(signals: LifecycleSignals(backgrounded: backgrounded)))
    self.watchesNetwork = watchesNetwork
    watchNetwork()
  }

  deinit {
    let (subscribers, pathReaders) = state.withLock { state in
      state.monitor?.cancel()
      return (Array(state.subscribers.values), Array(state.pathReaders.values))
    }
    for subscriber in subscribers { subscriber.finish() }
    for reader in pathReaders { reader.finish() }
  }

  /// False only in the background. A Control Center pull or a system alert
  /// leaves the app in front: its sockets stay open.
  public var isForeground: Bool { state.withLock { !$0.signals.backgrounded } }

  /// True until proven offline.
  public var isOnline: Bool { state.withLock { $0.signals.online } }

  /// Events from now on. Every stream gets all of them, in order.
  public func events() -> AsyncStream<AppLifecycleEvent> {
    let (stream, continuation) = AsyncStream.makeStream(of: AppLifecycleEvent.self)
    let id = UUID()
    state.withLock { $0.subscribers[id] = continuation }
    continuation.onTermination = { [weak self] _ in
      _ = self?.state.withLock { $0.subscribers.removeValue(forKey: id) }
    }
    return stream
  }

  /// The network itself, for a caller that applies the rules of ``events()`` on its own: the
  /// last reading first (online until the system has said something), then every change.
  public func networkPaths() -> AsyncStream<NetworkPath> {
    let (stream, continuation) = AsyncStream.makeStream(of: NetworkPath.self)
    let id = UUID()
    continuation.onTermination = { [weak self] _ in
      _ = self?.state.withLock { $0.pathReaders.removeValue(forKey: id) }
    }
    state.withLock { state in
      state.pathReaders[id] = continuation
      continuation.yield(state.path)
    }
    return stream
  }

  func enteredBackground() {
    publish { $0.enteredBackground() }
  }

  func becameActive() {
    let returned = publish { $0.becameActive() }
    // Path changes can be missed while iOS suspends the app.
    if returned { watchNetwork() }
  }

  func networkChanged(to path: NetworkPath) {
    state.withLock { Self.networkChanged(&$0, to: path) }
  }

  private static func networkChanged(_ state: inout State, to path: NetworkPath) {
    if path != state.path {
      state.path = path
      for reader in state.pathReaders.values { reader.yield(path) }
    }
    _ = publish(&state) { $0.networkChanged(to: path) }
  }

  @discardableResult
  private func publish(
    _ change: @Sendable (inout LifecycleSignals) -> [AppLifecycleEvent]
  ) -> Bool {
    state.withLock { Self.publish(&$0, change) }
  }

  /// Yields inside the lock, so every stream sees one order.
  private static func publish(
    _ state: inout State, _ change: (inout LifecycleSignals) -> [AppLifecycleEvent]
  ) -> Bool {
    let events = change(&state.signals)
    for event in events {
      for subscriber in state.subscribers.values { subscriber.yield(event) }
    }
    return !events.isEmpty
  }

  /// A new monitor reports the current path right away, which is how a return
  /// from the background reads it again. Updates of the one it replaces are dropped.
  private func watchNetwork() {
    guard watchesNetwork else { return }
    let monitor = NWPathMonitor()
    let generation = state.withLock { state in
      state.monitor?.cancel()
      state.monitor = monitor
      state.monitorGeneration += 1
      return state.monitorGeneration
    }
    monitor.pathUpdateHandler = { [weak self] path in
      let path = NetworkPath(path)
      self?.state.withLock { state in
        guard state.monitorGeneration == generation else { return }
        Self.networkChanged(&state, to: path)
      }
    }
    monitor.start(queue: DispatchQueue(label: "dev.ryco.platform.network-path"))
  }
}

/// One reading of the network.
public struct NetworkPath: Equatable, Sendable {
  public enum Kind: Sendable { case wifi, cellular, wiredEthernet }

  public var online: Bool
  /// What tells two networks apart; nil when offline or not known.
  public var kind: Kind?
}

extension NetworkPath {
  /// The kinds in expo-network's order: a path through an `.other` interface,
  /// such as a VPN, has no known kind.
  init(_ path: NWPath) {
    self.init(satisfied: path.status == .satisfied, uses: path.usesInterfaceType)
  }

  init(satisfied: Bool, uses: (NWInterface.InterfaceType) -> Bool) {
    online = satisfied
    guard satisfied else { return }
    let types: [NWInterface.InterfaceType] = [.other, .wifi, .cellular, .loopback, .wiredEthernet]
    switch types.first(where: uses) {
    case .wifi: kind = .wifi
    case .cellular: kind = .cellular
    case .wiredEthernet: kind = .wiredEthernet
    default: kind = nil
    }
  }
}

/// The rules themselves, without any system object.
struct LifecycleSignals: Sendable {
  private(set) var backgrounded: Bool
  private(set) var online = true
  private var kind: NetworkPath.Kind?

  init(backgrounded: Bool) {
    self.backgrounded = backgrounded
  }

  mutating func enteredBackground() -> [AppLifecycleEvent] {
    if backgrounded { return [] }
    backgrounded = true
    return [.background]
  }

  /// `resume` too: iOS closed the sockets while the app was suspended.
  mutating func becameActive() -> [AppLifecycleEvent] {
    guard backgrounded else { return [] }
    backgrounded = false
    return [.foreground, .resume]
  }

  mutating func networkChanged(to path: NetworkPath) -> [AppLifecycleEvent] {
    let previous = kind
    kind = path.online ? path.kind : nil
    if path.online != online {
      online = path.online
      return [online ? .online : .offline]
    }
    // The first known kind, also after a stretch of unknown, is not a change.
    guard online, let previous, let kind, kind != previous else { return [] }
    return [.networkChanged]
  }
}
