import Foundation
import os

/// What the start of the app is measured by: when the workspace and its first chats were on
/// screen. Each is written once, to the log ("launch"), in milliseconds since the process began.
@MainActor enum LaunchMark: String {
  case workspace
  case chats

  private static let log = Logger(
    subsystem: Bundle.main.bundleIdentifier ?? "dev.ryco", category: "launch")
  private static var written: Set<LaunchMark> = []

  /// Called when the view appears; the frame with it is committed after that.
  func reached() {
    guard Self.written.insert(self).inserted else { return }
    DispatchQueue.main.async {
      guard let began = Self.processStart else { return }
      let elapsed = Int(Date.now.timeIntervalSince(began) * 1000)
      Self.log.notice("\(rawValue, privacy: .public) on screen after \(elapsed) ms")
    }
  }

  private static var processStart: Date? {
    var info = kinfo_proc()
    var size = MemoryLayout<kinfo_proc>.stride
    var name: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
    guard sysctl(&name, UInt32(name.count), &info, &size, nil, 0) == 0 else { return nil }
    let start = info.kp_proc.p_starttime
    return Date(
      timeIntervalSince1970: TimeInterval(start.tv_sec) + TimeInterval(start.tv_usec) / 1_000_000)
  }
}
