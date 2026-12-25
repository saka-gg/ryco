#if DEBUG
  import Foundation
  import RycoRuntime

  /// What happened to the connections of this start, as a file to copy off a phone. In development
  /// builds only: the link `ryco-native://debug/connection-log` writes it.
  enum ConnectionLog {
    static let file = URL.cachesDirectory.appending(path: "connection-log.txt")

    static func isLink(_ url: URL) -> Bool {
      url.host() == "debug" && url.path() == "/connection-log"
    }

    @MainActor static func save(from core: RycoCore) async {
      let title = "Could not write the connection log"
      guard let log = await core.attempt(DiagnosticsReadConnectionLogCommand(), orSay: title)
      else { return }
      do {
        try Data(log.text.utf8).write(to: file, options: .atomic)
        CoreNotices.shared.say("Connection log written", detail: file.lastPathComponent)
      } catch {
        CoreNotices.shared.say(title, detail: error.localizedDescription)
      }
    }
  }
#endif
