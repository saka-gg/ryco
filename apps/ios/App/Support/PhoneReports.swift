import OSLog
import RycoPlatform
import RycoRuntime
import UIKit

/// What the core cannot see for itself: the phone's languages and voices, whether its screen is
/// being recorded, and how the app or the core crashed.
@MainActor final class PhoneReports {
  private static let log = Logger(subsystem: "dev.ryco.app", category: "crashes")

  private let core: RycoCore
  private var watches: [Task<Void, Never>] = []
  private var reportsVoices = false
  private var isRecordingCrash = false

  init(core: RycoCore) {
    self.core = core
    sayDevice()
    watches = [
      Task { [weak self] in
        for await _ in ScreenCapture.changes() { self?.sayDevice() }
      },
      Task { [weak self] in
        let changes = NotificationCenter.default.notifications(
          named: NSLocale.currentLocaleDidChangeNotification)
        for await _ in changes.map({ _ in }) { self?.sayDevice() }
      },
      Task { [weak self] in
        for await crashes in CrashReport.arriving() {
          for crash in crashes {
            await self?.record(crash.message, stack: crash.stack, at: crash.date)
          }
        }
      },
    ]
    core.onUncaughtException = { [weak self] message, stack in
      guard let self, !isRecordingCrash else { return }
      // One at a time: recording could be what fails.
      isRecordingCrash = true
      Task {
        await self.record(message, stack: stack, at: .now)
        self.isRecordingCrash = false
      }
    }
  }

  isolated deinit {
    for watch in watches { watch.cancel() }
  }

  /// From the first page that lists them: loading them takes the system a moment.
  func sayVoices() {
    guard !reportsVoices else { return }
    reportsVoices = true
    watches.append(
      Task { [weak self] in
        await self?.loadVoices()
        for await _ in DeviceVoice.changes.map({ _ in }) { await self?.loadVoices() }
      })
  }

  private func loadVoices() async {
    let voices = await Task.detached { DeviceVoice.installed() }.value
    core.keep(
      SettingsReportVoicesCommand(
        voices: voices.map {
          SettingsVoice(
            id: $0.id, name: $0.name, language: $0.language, quality: .init($0.quality))
        }))
  }

  private func sayDevice() {
    core.keep(
      SettingsReportDeviceCommand(
        languages: Locale.preferredLanguages, isScreenCaptured: ScreenCapture.isCaptured))
  }

  private func record(_ message: String, stack: String?, at date: Date) async {
    // Nothing to tell the person: without a running core there is no list to add to, and the
    // screen says that already. The system's log has the crash too.
    do {
      _ = try await core.run(
        SettingsRecordCrashCommand(at: date.formatted(.iso8601), message: message, stack: stack))
    } catch {
      Self.log.error("A crash could not be recorded: \(error, privacy: .public)")
    }
  }
}

extension SettingsVoiceQuality {
  fileprivate init(_ quality: DeviceVoice.Quality) {
    self =
      switch quality {
      case .standard: .default
      case .enhanced: .enhanced
      case .premium: .premium
      }
  }
}
