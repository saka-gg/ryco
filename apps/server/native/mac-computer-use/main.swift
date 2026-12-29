import AppKit
import AVFoundation
import ScreenCaptureKit

// One process, one explicit picker selection, no input API. The only output to the
// invoking terminal is the version handshake. Screen buffers never leave this app.
final class Preview: NSObject, NSApplicationDelegate, NSWindowDelegate, SCContentSharingPickerObserver,
    SCStreamDelegate, SCStreamOutput {
    private let picker = SCContentSharingPicker.shared
    private let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 720, height: 480),
                                  styleMask: [.titled, .closable], backing: .buffered, defer: false)
    private let display = AVSampleBufferDisplayLayer()
    private let choose = NSButton()
    private let message = NSTextField(labelWithString: "Choose one window to preview here for up to 60 seconds.")
    private var stream: SCStream?
    private var selecting = false
    private var stopped = false
    private var failed = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        window.sharingType = .none
        window.title = "Ryco • Local window preview"
        window.isReleasedWhenClosed = false
        window.isRestorable = false
        window.delegate = self
        window.center()
        let panel = window.contentView!
        panel.wantsLayer = true
        display.frame = NSRect(x: 16, y: 66, width: 688, height: 398)
        display.videoGravity = .resizeAspect
        panel.layer?.addSublayer(display)
        message.frame = NSRect(x: 20, y: 24, width: 440, height: 20)
        panel.addSubview(message)
        choose.title = "Choose Window…"
        choose.bezelStyle = .rounded
        choose.frame = NSRect(x: 455, y: 14, width: 150, height: 36)
        choose.target = self
        choose.action = #selector(selectWindow)
        panel.addSubview(choose)
        let stop = NSButton(title: "Stop", target: self, action: #selector(finish))
        stop.keyEquivalent = "\u{1b}"
        stop.frame = NSRect(x: 609, y: 14, width: 96, height: 36)
        panel.addSubview(stop)
        let workspace = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.willSleepNotification, NSWorkspace.screensDidSleepNotification,
                     NSWorkspace.sessionDidResignActiveNotification] {
            workspace.addObserver(self, selector: #selector(finish), name: name, object: nil)
        }
        DistributedNotificationCenter.default().addObserver(self, selector: #selector(finish),
            name: Notification.Name("com.apple.screenIsLocked"), object: nil)
        FileHandle.standardInput.readabilityHandler = { _ in
            DispatchQueue.main.async { self.finish() } // EOF, disconnect or unexpected input
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 60) { self.finish() }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate()
    }

    @objc private func selectWindow() {
        guard !stopped, !selecting, stream == nil, NSApp.isActive else { return }
        selecting = true
        choose.isEnabled = false
        var config = SCContentSharingPickerConfiguration()
        config.allowedPickerModes = [.singleWindow]
        config.allowsChangingSelectedContent = false
        config.excludedBundleIDs = [Bundle.main.bundleIdentifier!]
        picker.defaultConfiguration = config
        picker.add(self)
        picker.isActive = true
        picker.present(using: .window)
    }

    func contentSharingPicker(_ picker: SCContentSharingPicker, didUpdateWith filter: SCContentFilter,
                              for stream: SCStream?) {
        DispatchQueue.main.async {
            guard self.selecting, !self.stopped, stream == nil, self.stream == nil,
                  filter.style == .window, filter.includedWindows.count == 1,
                  let owner = filter.includedWindows.first?.owningApplication,
                  !owner.bundleIdentifier.isEmpty, owner.processID != getpid(),
                  !self.excluded(owner) else { self.finish(); return }
            self.selecting = false
            let config = SCStreamConfiguration()
            config.width = 1376
            config.height = 796
            config.minimumFrameInterval = CMTime(value: 1, timescale: 12)
            config.queueDepth = 3
            config.capturesAudio = false
            config.captureMicrophone = false
            config.showsCursor = false
            config.preservesAspectRatio = true
            config.includeChildWindows = false
            let capture = SCStream(filter: filter, configuration: config, delegate: self)
            self.stream = capture
            self.message.stringValue = "View only • Stop or close this window to end sharing."
            do {
                try capture.addStreamOutput(self, type: .screen, sampleHandlerQueue: .main)
                capture.startCapture { error in
                    if error != nil { DispatchQueue.main.async { self.fail() } }
                }
            } catch { self.fail() }
        }
    }

    // Generated from the same exclusions as the Desktop backend at build time.
    private func excluded(_ owner: SCRunningApplication) -> Bool {
        guard let ids = Bundle.main.object(forInfoDictionaryKey: "ExcludedIDs") as? [String],
              let prefixes = Bundle.main.object(forInfoDictionaryKey: "ExcludedPrefixes") as? [String],
              let names = Bundle.main.object(forInfoDictionaryKey: "ExcludedNames") as? [String]
        else { return true }
        let id = owner.bundleIdentifier.lowercased()
        let name = owner.applicationName.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
        return id.hasPrefix("com.laurinfrank.ryco") || ids.contains(id) ||
            prefixes.contains(where: id.hasPrefix) ||
            names.contains(where: { name == $0 || name.hasPrefix($0 + " ") || name == $0 + ".app" })
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard !stopped, self.stream === stream, type == .screen, sample.isValid,
              let info = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
                as? [[SCStreamFrameInfo: Any]])?.first,
              let raw = info[.status] as? Int, let status = SCFrameStatus(rawValue: raw)
        else { return }
        if status == .idle || (status == .started && sample.imageBuffer == nil) { return }
        guard status == .complete || status == .started, sample.imageBuffer != nil,
              display.sampleBufferRenderer.status != .failed else { fail(); return }
        if display.sampleBufferRenderer.isReadyForMoreMediaData {
            display.sampleBufferRenderer.enqueue(sample)
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        DispatchQueue.main.async { self.finish() }
    }
    func contentSharingPicker(_ picker: SCContentSharingPicker, didCancelFor stream: SCStream?) {
        DispatchQueue.main.async { self.finish() }
    }
    func contentSharingPickerStartDidFailWithError(_ error: Error) {
        DispatchQueue.main.async { self.fail() }
    }
    func windowWillClose(_ notification: Notification) { finish() }
    func applicationDidHide(_ notification: Notification) { finish() }

    private func fail() {
        failed = true
        finish()
    }

    @objc private func finish() {
        guard !stopped else { return }
        stopped = true
        FileHandle.standardInput.readabilityHandler = nil
        display.removeFromSuperlayer()
        window.orderOut(nil)
        picker.remove(self)
        picker.isActive = false
        stream?.stopCapture(completionHandler: nil)
        stream = nil
        if failed { exit(1) }
        NSApp.terminate(nil)
    }
}

#if RYCO_RELEASE
guard getuid() != 0, getuid() == geteuid(), getppid() > 1,
      let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
else { exit(1) }
alarm(10)
print("ryco-cli-computer-use 1 \(version) single-window-preview")
fflush(stdout)
guard readLine() == "preview" else { exit(1) }
alarm(0)
let app = NSApplication.shared
let preview = Preview()
app.setActivationPolicy(.regular)
app.delegate = preview
app.run()
#else
// Compile-only builds cannot enter the picker or display a window.
exit(1)
#endif
