import ImageIO
import RycoDesign
import RycoRuntime
import SwiftUI

/// The files a message carries: the agent's pages in place, video and sound across the bubble, the
/// rest in a strip.
struct MessageAttachments: View {
  let message: ThreadMessage

  var body: some View {
    let media = message.attachments.filter { $0.kind == .video || $0.kind == .audio }
    let strip = message.attachments.filter {
      $0.kind != .video && $0.kind != .audio && $0.frames == nil
    }
    VStack(alignment: .leading, spacing: .ryco.x2) {
      ForEach(message.attachments.filter { $0.frames != nil }, id: \.id) {
        PageInPlace(attachment: $0, frames: $0.frames ?? [])
      }
      ForEach(media, id: \.id) { FileTile(attachment: $0, message: message, isWide: true) }
      if strip.count == 1 {
        item(strip[0])
      } else if !strip.isEmpty {
        ScrollView(.horizontal) {
          HStack(alignment: .top, spacing: .ryco.x2) {
            ForEach(strip, id: \.id) { item($0) }
          }
        }
        .scrollIndicators(.hidden)
      }
    }
  }

  @ViewBuilder private func item(_ attachment: ThreadAttachment) -> some View {
    if attachment.kind == .image {
      ImageTile(attachment: attachment, message: message)
    } else {
      FileTile(attachment: attachment, message: message, isWide: false)
    }
  }
}

private struct ImageTile: View {
  let attachment: ThreadAttachment
  let message: ThreadMessage

  private static let side: CGFloat = 144

  @Environment(ThreadActions.self) private var actions
  @Environment(\.displayScale) private var displayScale
  @State private var image: UIImage?
  @State private var isLoading = false
  @State private var failed = false

  var body: some View {
    Button {
      Task {
        if image == nil { await load(asked: true) }
        // The original, which the tile never reads.
        if image != nil { actions.opened = ThreadOpened(attachment) }
      }
    } label: {
      ZStack {
        if let image {
          Image(uiImage: image).resizable().scaledToFill()
        } else if isLoading || message.sending {
          ProgressView().tint(.ryco.spinner)
        } else {
          Text(failed ? "Tap to retry" : "\(attachment.name) · Tap to load")
            .rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
            .multilineTextAlignment(.center)
            .padding(.ryco.x2)
        }
      }
      .frame(width: Self.side, height: height)
      .background(.ryco.subtle)
      .clipShape(.ryco(.card))
      .contentShape(.ryco(.card))
    }
    .buttonStyle(.rycoPress)
    .accessibilityLabel(attachment.name)
    .accessibilityValue(image == nil ? "" : "Loaded")
    .accessibilityHint(failed ? "Loads the image again" : "Opens the image")
    .accessibilityIdentifier("thread.attachment")
    // A message on its way has nothing on the machine to read yet.
    .task(id: message.sending) { if !message.sending { await load(asked: false) } }
  }

  /// The size is known before the image is, so the row does not grow when it comes.
  private var height: CGFloat {
    guard let width = attachment.width, let height = attachment.height, width > 0, height > 0
    else { return Self.side }
    // A long screenshot would push the message off the screen.
    return min(max(Self.side * height / width, 44), Self.side * 3)
  }

  private func load(asked: Bool) async {
    guard image == nil, !isLoading else { return }
    let key = "\(message.messageId) \(attachment.id)" as NSString
    if let known = actions.tiles.object(forKey: key) {
      image = known
      return
    }
    isLoading = true
    defer { isLoading = false }
    do {
      guard
        let data = try await actions.preview(of: attachment, in: message.messageId, asked: asked)
      else { return }
      image = await Self.thumbnail(data, points: max(Self.side, height), scale: displayScale)
      failed = image == nil
      if let image, !attachment.id.isEmpty { actions.tiles.setObject(image, forKey: key) }
    } catch {
      failed = !Task.isCancelled
    }
  }

  /// Decoded at the size it is shown, away from the main thread.
  @concurrent private static func thumbnail(
    _ data: Data, points: CGFloat, scale: CGFloat
  ) async -> UIImage? {
    let options =
      [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: points * scale,
      ] as CFDictionary
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
      let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options)
    else { return nil }
    return UIImage(cgImage: image, scale: scale, orientation: .up)
  }
}

private struct FileTile: View {
  let attachment: ThreadAttachment
  let message: ThreadMessage
  let isWide: Bool

  @Environment(ThreadActions.self) private var actions
  @State private var isLoading = false
  @State private var error: String?

  var body: some View {
    Button {
      if let viewer = ThreadOpened(attachment) {
        actions.opened = viewer
        return
      }
      isLoading = true
      Task {
        defer { isLoading = false }
        do {
          let file = try await actions.file(attachment, of: attachment.messageId)
          actions.opened = ThreadOpened(file: file, attachment)
          error = nil
        } catch let failure as CommandError<ThreadReadAttachmentCommand.Failure> {
          error = failure.message
        } catch {
          self.error = "This file could not be opened."
        }
      }
    } label: {
      VStack(alignment: .leading, spacing: .ryco.x1) {
        Text(attachment.name).rycoFont(.footnote, .bold).foregroundStyle(.ryco.foreground)
          .lineLimit(2)
        Text(detail).rycoFont(.label)
          .foregroundStyle(error == nil ? .ryco.foregroundMuted : .ryco.dangerForeground)
      }
      .multilineTextAlignment(.leading)
      .padding(.horizontal, .ryco.x3)
      .padding(.vertical, .ryco.x2)
      .frame(
        minWidth: isWide ? 0 : 176, maxWidth: isWide ? .infinity : 176,
        minHeight: isWide ? 64 : 80, alignment: .leading
      )
      .background(.ryco.subtle, in: .ryco(.card))
    }
    .buttonStyle(.rycoPress)
    .disabled(!opens || isLoading)
    .accessibilityIdentifier("thread.attachment")
  }

  private var opens: Bool { attachment.kind != .unknown }

  private var detail: String {
    if let error { return "\(error) Tap to retry." }
    if isLoading { return "Loading…" }
    return opens ? "\(attachment.detail) · Tap to open" : attachment.detail
  }
}
