import ImageIO
import QuickLook
import RycoDesign
import RycoRuntime
import SwiftUI

/// Something a message carries, open over the screen.
struct ThreadOpened: Identifiable, Equatable {
  enum Place: Equatable {
    case page, image
    case file(URL)
  }

  let place: Place
  let messageId: String
  let attachment: ThreadAttachment

  /// An attachment's id is only its own within its message.
  var id: String { "\(messageId) \(attachment.id)" }

  /// Nil for what has to be read first and shown as a file.
  init?(_ attachment: ThreadAttachment, of messageId: String) {
    switch attachment.kind {
    case .page: place = .page
    case .image: place = .image
    default: return nil
    }
    self.messageId = messageId
    self.attachment = attachment
  }

  init(file: URL, _ attachment: ThreadAttachment, of messageId: String) {
    place = .file(file)
    self.messageId = messageId
    self.attachment = attachment
  }
}

extension View {
  /// Opens pages in the app's own browser, images in the chat's gallery and the rest in the
  /// system's preview.
  func threadViewer(_ opened: Binding<ThreadOpened?>) -> some View {
    modifier(ThreadViewer(opened: opened))
  }

  func threadShare(_ file: Binding<URL?>) -> some View {
    sheet(isPresented: file.isSome()) {
      if let file = file.wrappedValue {
        ShareSheet(file: file).presentationDetents([.medium, .large])
      }
    }
  }
}

private struct ThreadViewer: ViewModifier {
  @Binding var opened: ThreadOpened?

  func body(content: Content) -> some View {
    content
      .fullScreenCover(item: covering) { item in
        if item.place == .page { ThreadPageScreen(page: item) } else { ThreadGallery(first: item) }
      }
      .quickLookPreview(file)
  }

  private var covering: Binding<ThreadOpened?> {
    Binding {
      if case .file = opened?.place { nil } else { opened }
    } set: {
      opened = $0
    }
  }

  private var file: Binding<URL?> {
    Binding {
      if case .file(let url) = opened?.place { url } else { nil }
    } set: {
      if $0 == nil { opened = nil }
    }
  }
}

extension Binding {
  /// Whether there is a value; false takes it away.
  func isSome<Wrapped: Sendable>() -> Binding<Bool> where Value == Wrapped? {
    Binding<Bool> {
      wrappedValue != nil
    } set: {
      if !$0 { wrappedValue = nil }
    }
  }
}

private struct ShareSheet: UIViewControllerRepresentable {
  let file: URL

  func makeUIViewController(context: Context) -> UIActivityViewController {
    let controller = UIActivityViewController(activityItems: [file], applicationActivities: nil)
    let dismiss = context.environment.dismiss
    // Its cross closes nothing by itself inside a sheet. One activity called off leaves the others.
    controller.completionWithItemsHandler = { activity, isCompleted, _, _ in
      if isCompleted || activity == nil { dismiss() }
    }
    return controller
  }

  func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

/// Pictures decoded at the size they are shown, away from the main thread.
enum ThreadPicture {
  @concurrent static func decode(base64: String?, side: CGFloat) async -> UIImage? {
    guard let base64, let data = Data(base64Encoded: base64) else { return nil }
    return CGImageSourceCreateWithData(data as CFData, nil).flatMap { draw($0, side: side) }
  }

  @concurrent static func read(_ file: URL, side: CGFloat) async -> UIImage? {
    CGImageSourceCreateWithURL(file as CFURL, nil).flatMap { draw($0, side: side) }
  }

  private static func draw(_ source: CGImageSource, side: CGFloat) -> UIImage? {
    let options =
      [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceShouldCacheImmediately: true,
        kCGImageSourceThumbnailMaxPixelSize: side,
      ] as CFDictionary
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options).map { UIImage(cgImage: $0) }
  }
}
