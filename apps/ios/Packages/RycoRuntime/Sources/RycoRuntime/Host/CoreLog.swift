import Foundation
import os

/// The core's console, and what the bridge itself has to say, in the system log:
/// `log stream --predicate 'category == "ryco-core"'`.
enum CoreLog {
  private static let logger = Logger(
    subsystem: Bundle.main.bundleIdentifier ?? "space.ryco", category: "ryco-core")

  static func write(_ message: String, level: String) {
    let type: OSLogType =
      switch level {
      case "debug": .debug
      case "warn": .default
      case "error": .error
      default: .info
      }
    write(message, type: type)
  }

  static func error(_ message: String) {
    write(message, type: .error)
  }

  private static func write(_ message: String, type: OSLogType) {
    #if DEBUG
      logger.log(level: type, "\(message, privacy: .public)")
    #else
      // May quote a chat or an address, so a released app redacts it.
      logger.log(level: type, "\(message, privacy: .private)")
    #endif
  }
}
