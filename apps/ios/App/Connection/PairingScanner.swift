@preconcurrency import AVFoundation
import RycoDesign
import RycoRuntime
import SwiftUI

/// The row that opens the camera, and the camera in its place.
struct PairingScanner: View {
  @Environment(\.connectionTexts) private var texts
  @Binding var isScanning: Bool
  let scanned: (String) -> Void

  var body: some View {
    CodeScanner(id: "pairing", isScanning: $isScanning, scanned: scanned) { open in
      Button(action: open) {
        HStack(spacing: .ryco.x3) {
          VStack(alignment: .leading, spacing: .ryco.x0_5) {
            Text(texts.scan)
              .rycoFont(.body, .bold)
              .foregroundStyle(.ryco.foreground)
            Text(texts.scanHint)
              .rycoFont(.label, .medium)
              .foregroundStyle(.ryco.foregroundMuted)
          }
          .multilineTextAlignment(.leading)
          .frame(maxWidth: .infinity, alignment: .leading)
          RycoSymbol("chevron.right", size: 14, weight: .semibold)
            .foregroundStyle(.ryco.chevron)
        }
        .padding(.horizontal, .ryco.x4)
        .padding(.vertical, .ryco.x3)
        .frame(minHeight: 64)
        .rycoSurface(.ryco.card, border: .ryco.border)
        .contentShape(.ryco(.card))
      }
      .buttonStyle(.rycoPress)
      .accessibilityIdentifier("pairing.scan")
    }
  }
}

/// A button that opens the camera, and the camera in its place. What a code says goes to `scanned`
/// as it is: reading and trusting it is the core's business.
struct CodeScanner<Opener: View>: View {
  @Environment(\.connectionTexts) private var texts
  /// What the identifiers of its controls start with.
  let id: String
  @Binding var isScanning: Bool
  var noCamera: String? = nil
  let scanned: (String) -> Void
  @ViewBuilder let opener: (_ open: @escaping () -> Void) -> Opener

  @Environment(AppModel.self) private var model
  @Environment(\.openURL) private var openURL
  @State private var problem: Problem?

  private enum Problem { case denied, noCamera }

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      if isScanning {
        camera
          .frame(maxWidth: .infinity)
          .frame(height: 260)
          .background(.black)
          .clipShape(.ryco(.card))
          .overlay { RoundedRectangle.ryco(.card).strokeBorder(.ryco.border) }
          .overlay(alignment: .bottom) {
            Button(texts.cancelScan) { isScanning = false }
              .buttonStyle(.rycoPrimary)
              .padding(.bottom, .ryco.x3)
              .accessibilityIdentifier("\(id).cancel-scan")
          }
      } else {
        opener(open)
      }
      if let problem {
        Text(problem == .denied ? texts.permission : (noCamera ?? texts.noCamera))
          .rycoFont(.footnote)
          .foregroundStyle(.ryco.dangerForeground)
          .accessibilityIdentifier("\(id).scan-problem")
        if problem == .denied, let settings = URL(string: UIApplication.openSettingsURLString) {
          Button(texts.openSettings) { openURL(settings) }
            .buttonStyle(.rycoRowAction)
        }
      }
    }
  }

  @ViewBuilder private var camera: some View {
    if let source = model.launch.scannedCode {
      Color.clear.task { if let code = await source.read() { found(code) } }
    } else {
      QRCamera(found: found) {
        problem = .noCamera
        isScanning = false
      }
      .accessibilityLabel(texts.camera)
    }
  }

  private func open() {
    problem = nil
    guard model.launch.scannedCode == nil else {
      isScanning = true
      return
    }
    Task {
      // Asks the first time, and answers at once afterwards.
      if await AVCaptureDevice.requestAccess(for: .video) {
        isScanning = true
      } else {
        problem = .denied
      }
    }
  }

  private func found(_ code: String) {
    guard isScanning else { return }
    isScanning = false
    UINotificationFeedbackGenerator().notificationOccurred(.success)
    scanned(code)
  }
}

/// The back camera, reading QR codes. Calls `found` for the first one only.
private struct QRCamera: UIViewRepresentable {
  let found: (String) -> Void
  let failed: () -> Void

  func makeCoordinator() -> Reader { Reader() }

  func makeUIView(context: Context) -> Preview {
    let view = Preview()
    view.layer.videoGravity = .resizeAspectFill
    view.layer.session = context.coordinator.session
    context.coordinator.found = found
    if !context.coordinator.start() {
      // Not while the view is being made.
      Task { failed() }
    }
    return view
  }

  func updateUIView(_ view: Preview, context: Context) {}

  static func dismantleUIView(_ view: Preview, coordinator: Reader) { coordinator.stop() }

  final class Preview: UIView {
    override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
    override var layer: AVCaptureVideoPreviewLayer { super.layer as! AVCaptureVideoPreviewLayer }
  }

  @MainActor final class Reader: NSObject, @preconcurrency AVCaptureMetadataOutputObjectsDelegate {
    let session = AVCaptureSession()
    var found: ((String) -> Void)?
    /// Starting and stopping block for a moment, so they happen here.
    private let queue = DispatchQueue(label: "ryco.qr-camera")

    /// False without a camera.
    func start() -> Bool {
      let output = AVCaptureMetadataOutput()
      guard let camera = AVCaptureDevice.default(for: .video),
        let input = try? AVCaptureDeviceInput(device: camera),
        session.canAddInput(input), session.canAddOutput(output)
      else { return false }
      session.addInput(input)
      session.addOutput(output)
      guard output.availableMetadataObjectTypes.contains(.qr) else { return false }
      output.metadataObjectTypes = [.qr]
      output.setMetadataObjectsDelegate(self, queue: .main)
      queue.async { [session] in session.startRunning() }
      return true
    }

    func stop() {
      found = nil
      queue.async { [session] in session.stopRunning() }
    }

    func metadataOutput(
      _ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject],
      from connection: AVCaptureConnection
    ) {
      let codes = objects.compactMap { ($0 as? AVMetadataMachineReadableCodeObject)?.stringValue }
      guard let code = codes.first, let found else { return }
      self.found = nil
      found(code)
    }
  }
}
