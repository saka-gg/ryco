import PhotosUI
import RycoDesign
import RycoPlatform
import SwiftUI
import UniformTypeIdentifiers

/// Where a file comes from.
enum AttachmentSource: String {
  case photos, camera, files

  /// The entries of an "Attach" menu, by the sources' names.
  static func actions(isDisabled: Bool = false) -> [RycoMenuAction] {
    func action(_ source: AttachmentSource, _ title: String, _ symbol: String) -> RycoMenuAction {
      RycoMenuAction(
        id: source.rawValue, title: title, systemImage: symbol, isDisabled: isDisabled)
    }
    var actions = [action(.photos, "Photo Library", "photo.on.rectangle")]
    if UIImagePickerController.isSourceTypeAvailable(.camera) {
      actions.append(action(.camera, "Take Photo", "camera"))
    }
    actions.append(action(.files, "Choose Files", "folder"))
    return actions
  }
}

extension View {
  /// Opens the photo library, the camera or the file browser and hands over what was chosen there,
  /// before the app has a copy of it.
  ///
  /// - Parameters:
  ///   - freeSlots: how many files can still be added.
  ///   - acceptsFiles: videos can be added too.
  func attachmentPicker(
    source: Binding<AttachmentSource?>, freeSlots: Int, acceptsFiles: Bool,
    onPick: @escaping ([ComposerModel.Picked]) -> Void
  ) -> some View {
    modifier(
      AttachmentPicker(
        source: source, freeSlots: freeSlots, acceptsFiles: acceptsFiles, onPick: onPick))
  }

  func attachmentFileImporter(
    isPresented: Binding<Bool>, isMultiple: Bool, onPick: @escaping ([URL]) -> Void
  ) -> some View {
    fileImporter(
      isPresented: isPresented, allowedContentTypes: [.item], allowsMultipleSelection: isMultiple
    ) { result in
      switch result {
      case .success(let files): if !files.isEmpty { onPick(files) }
      case .failure(let error):
        CoreNotices.shared.say("Not attached", detail: error.localizedDescription)
      }
    }
  }
}

private struct AttachmentPicker: ViewModifier {
  @Binding var source: AttachmentSource?
  let freeSlots: Int
  let acceptsFiles: Bool
  let onPick: ([ComposerModel.Picked]) -> Void

  @State private var photos: [PhotosPickerItem] = []

  func body(content: Content) -> some View {
    content
      .photosPicker(
        isPresented: shows(.photos), selection: $photos, maxSelectionCount: max(1, freeSlots),
        selectionBehavior: .ordered, matching: acceptsFiles ? .any(of: [.images, .videos]) : .images,
        // A JPEG for a HEIC photo: no provider reads HEIC.
        preferredItemEncoding: .compatible
      )
      .onChange(of: photos) {
        guard !photos.isEmpty else { return }
        onPick(photos.map(ComposerModel.Picked.photo))
        photos = []
      }
      .fullScreenCover(isPresented: shows(.camera)) {
        CameraView { onPick([.taken($0)]) }.ignoresSafeArea()
      }
      .attachmentFileImporter(isPresented: shows(.files), isMultiple: true) {
        onPick($0.map(ComposerModel.Picked.file))
      }
      .onChange(of: source) {
        // A UI test cannot use the file browser.
        let given = LaunchOptions.current.pickedFiles
        guard source == .files, !given.isEmpty else { return }
        source = nil
        onPick(given.map(ComposerModel.Picked.file))
      }
  }

  private func shows(_ wanted: AttachmentSource) -> Binding<Bool> {
    Binding {
      source == wanted && !(wanted == .files && !LaunchOptions.current.pickedFiles.isEmpty)
    } set: {
      if !$0, source == wanted { source = nil }
    }
  }
}

extension ComposerModel.Picked {
  static func file(_ file: URL) -> Self {
    let isImage = UTType(filenameExtension: file.pathExtension)?.conforms(to: .image) == true
    return Self(file.lastPathComponent, isImage ? .image : .file) {
      try await $0.add(copying: file)
    }
  }

  static func photo(_ item: PhotosPickerItem) -> Self {
    let isVideo = item.supportedContentTypes.contains { $0.conforms(to: .audiovisualContent) }
    let name = isVideo ? "video" : "photo"
    return Self(name, isVideo ? .file : .image) { _ in
      guard let photo = try await item.loadTransferable(type: PickedMedia.self) else {
        throw AttachmentStoreError.unreadable(name: name)
      }
      return photo.file
    }
  }

  static func taken(_ image: UIImage) -> Self {
    Self("photo.jpg") { store in
      guard let data = image.jpegData(compressionQuality: 0.8) else {
        throw AttachmentStoreError.unreadable(name: "photo.jpg")
      }
      return try await store.add(data, name: "photo.jpg")
    }
  }

  /// The app's copy of it.
  @MainActor func copied() async throws -> StoredAttachment {
    try await LaunchOptions.current.waitBeforeCopying()
    return try await copy(.shared)
  }
}

/// A photo or video from the library, copied while the system still lends it.
private struct PickedMedia: Transferable {
  let file: StoredAttachment

  static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(importedContentType: .item) {
      PickedMedia(file: try await AttachmentStore.shared.add(copying: $0.file))
    }
  }
}

private struct CameraView: UIViewControllerRepresentable {
  let onTake: (UIImage) -> Void

  @Environment(\.dismiss) private var dismiss

  func makeCoordinator() -> Coordinator { Coordinator() }

  func makeUIViewController(context: Context) -> UIImagePickerController {
    let picker = UIImagePickerController()
    picker.sourceType = .camera
    picker.delegate = context.coordinator
    return picker
  }

  func updateUIViewController(_ picker: UIImagePickerController, context: Context) {
    context.coordinator.onEnd = { image in
      if let image { onTake(image) }
      dismiss()
    }
  }

  final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
    var onEnd: (UIImage?) -> Void = { _ in }

    func imagePickerController(
      _ picker: UIImagePickerController,
      didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
    ) {
      onEnd(info[.originalImage] as? UIImage)
    }

    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { onEnd(nil) }
  }
}
