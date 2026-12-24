import RycoDesign
import RycoPlatform
import RycoRuntime
import SwiftUI

/// What goes along with the message: pictures as thumbnails, files with the state of their upload.
struct ComposerAttachmentStrip: View {
  let model: ComposerModel

  var body: some View {
    let rows = model.draft.lists.attachments.rows
    if !rows.isEmpty {
      ScrollView(.horizontal) {
        HStack(spacing: .ryco.x2_5) {
          ForEach(rows) { row in
            let attachment = row.value
            Group {
              switch attachment.kind {
              case .image: ImageTile(attachment: attachment) { model.removeAttachment(attachment.id) }
              case .file: FileTile(model: model, attachment: attachment)
              }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("composer.attachment")
          }
        }
      }
      .scrollIndicators(.hidden)
      .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
      .accessibilityIdentifier("composer.attachments")
    }
  }
}

private struct RemoveButton: View {
  /// How far the circle is from the tile's corner. The touch area ends there: the strip clips it.
  var inset: CGFloat = 0
  let name: String
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      RycoSymbol("xmark", size: 9, weight: .bold)
        .foregroundStyle(.white)
        .frame(width: 22, height: 22)
        .background(.black.opacity(0.55), in: .circle)
        .frame(width: 44, height: 44, alignment: .topTrailing)
        .padding([.top, .trailing], inset)
        .contentShape(.interaction, .rect)
    }
    .buttonStyle(.rycoPress)
    .accessibilityLabel("Remove \(name)")
    .accessibilityIdentifier("composer.attachment.remove")
  }
}

private struct ImageTile: View {
  private static let size: CGFloat = 64

  let attachment: ComposerAttachment
  let onRemove: () -> Void

  @Environment(\.displayScale) private var displayScale
  @State private var image: UIImage?

  var body: some View {
    ZStack {
      Color.ryco.subtle
      if let image {
        Image(uiImage: image).resizable().scaledToFill()
      } else if attachment.reference == nil, attachment.status != .copying {
        RycoSymbol("photo", size: 16).foregroundStyle(.ryco.iconSubtle)
      }
      if attachment.status == .copying { ProgressView().tint(.ryco.spinner) }
    }
    .frame(width: Self.size, height: Self.size)
    .clipShape(.rect(cornerRadius: 10))
    .accessibilityElement()
    .accessibilityAddTraits(.isImage)
    .accessibilityLabel(attachment.name)
    .accessibilityValue(attachment.status == .copying ? "Adding" : "")
    .overlay(alignment: .topTrailing) {
      RemoveButton(inset: .ryco.x1, name: attachment.name, action: onRemove)
    }
    .task(id: attachment.reference) {
      guard let url = attachment.reference.flatMap(AttachmentStore.shared.url(for:)) else { return }
      image = await Self.thumbnail(of: url, side: Self.size * displayScale)
    }
  }

  /// Reads no more of the picture than the tile can show.
  @concurrent private static func thumbnail(of url: URL, side: CGFloat) async -> UIImage? {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      // The longer side: twice the tile covers it for all but very long pictures.
      kCGImageSourceThumbnailMaxPixelSize: side * 2,
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
      .map { UIImage(cgImage: $0) }
  }
}

private struct FileTile: View {
  let model: ComposerModel
  let attachment: ComposerAttachment

  @State private var picksAgain = false

  var body: some View {
    HStack(spacing: .ryco.x1_5) {
      RycoSymbol("doc", size: 14).foregroundStyle(.ryco.foregroundMuted)
      VStack(alignment: .leading, spacing: 0) {
        Text(attachment.name).rycoFont(.label, .medium).foregroundStyle(.ryco.foreground)
        status
      }
      .lineLimit(1)
    }
    .padding(.horizontal, .ryco.x3)
    .padding(.vertical, .ryco.x2)
    .frame(minWidth: 176, maxWidth: 224, minHeight: 56, maxHeight: 56, alignment: .leading)
    .fixedSize(horizontal: true, vertical: false)
    .background(.ryco.subtle, in: .ryco(.card))
    // The button hangs over the corner.
    .padding([.top, .trailing], 10)
    .overlay(alignment: .topTrailing) {
      RemoveButton(name: attachment.name) { model.removeAttachment(attachment.id) }
    }
    .composerFilePicker(isPresented: $picksAgain, model: model, isMultiple: false) { files in
      // The new copy replaces the one that is gone.
      model.removeAttachment(attachment.id)
      model.attachFiles(files)
    }
  }

  @ViewBuilder private var status: some View {
    switch attachment.status {
    case .copying: note("Adding…")
    case .waiting: note("Uploading…")
    case .uploading: note("Uploading \(Int(((attachment.progress ?? 0) * 100).rounded()))%")
    case .ready:
      let size = attachment.sizeBytes.map(Self.size) ?? ""
      note(attachment.progress == nil ? size : "\(size) · Uploaded")
    case .failed:
      problem(attachment.problem ?? "Upload failed", color: .ryco.dangerForeground) {
        if attachment.canRetry {
          action("Retry", label: "Retry uploading \(attachment.name)") {
            model.retryAttachment(attachment.id)
          }
        }
      }
    case .attachAgain:
      problem("Attach again to send", color: .ryco.warning) {
        action("Attach again", label: "Attach \(attachment.name) again") { picksAgain = true }
      }
    }
  }

  private func note(_ text: String) -> some View {
    Text(text).rycoFont(.caption).monospacedDigit().foregroundStyle(.ryco.foregroundMuted)
      .accessibilityIdentifier("composer.attachment.status")
  }

  private func problem(
    _ text: String, color: Color, @ViewBuilder button: () -> some View
  ) -> some View {
    HStack(spacing: .ryco.x1) {
      Text(text).rycoFont(.caption).accessibilityIdentifier("composer.attachment.status")
      button()
    }
    .foregroundStyle(color)
  }

  private func action(
    _ title: String, label: String, perform: @escaping () -> Void
  ) -> some View {
    Button(action: perform) {
      Text(title).rycoFont(.caption, .medium).underline().fixedSize()
        .contentShape(.interaction, Rectangle().inset(by: -8))
    }
    .buttonStyle(.rycoPress)
    .accessibilityLabel(label)
    .accessibilityIdentifier("composer.attachment.retry")
  }

  private static func size(_ bytes: Int) -> String {
    let kilobyte = 1024.0
    let bytes = Double(bytes)
    if bytes >= kilobyte * kilobyte {
      return String(format: "%.1f MB", bytes / kilobyte / kilobyte)
    }
    return bytes >= kilobyte ? "\(Int((bytes / kilobyte).rounded())) KB" : "\(Int(bytes)) B"
  }
}
