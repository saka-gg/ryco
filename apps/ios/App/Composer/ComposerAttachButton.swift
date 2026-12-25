import PhotosUI
import RycoDesign
import RycoPlatform
import SwiftUI
import UniformTypeIdentifiers

/// The paperclip and its menu.
struct ComposerAttachButton: View {
  let model: ComposerModel

  @State private var isOpen = false
  /// Opens once the menu is gone: two presentations cannot overlap.
  @State private var next: Source?
  @State private var showsPhotos = false
  @State private var showsCamera = false
  @State private var showsFiles = false
  @State private var photos: [PhotosPickerItem] = []

  private enum Source: String { case photos, camera, files, command, mention }

  var body: some View {
    let isEnabled = model.chat.state?.controlsEnabled ?? false
    let freeSlots = model.draft.state?.freeSlots ?? 0
    Button {
      isOpen = true
    } label: {
      RycoSymbol("paperclip", size: 15)
        .foregroundStyle(.ryco.iconMuted)
        .frame(width: 24, height: 24)
        .composerHitArea(leading: 18)
    }
    .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtleStrong, in: .circle))
    .disabled(!isEnabled)
    .opacity(isEnabled ? 1 : 0.4)
    .accessibilityLabel("Add context")
    .accessibilityIdentifier("composer.attach")
    .rycoPopover(isPresented: $isOpen, width: 240, arrowEdge: .bottom) {
      RycoMenuPanel(actions(hasRoom: freeSlots > 0), title: "Attach") { next = Source(rawValue: $0) }
        .onDisappear(perform: open)
    }
    .photosPicker(
      isPresented: $showsPhotos, selection: $photos, maxSelectionCount: max(1, freeSlots),
      selectionBehavior: .ordered,
      matching: model.draft.state?.acceptsFiles == true ? .any(of: [.images, .videos]) : .images,
      // A JPEG for a HEIC photo: no provider reads HEIC.
      preferredItemEncoding: .compatible
    )
    .onChange(of: photos) {
      guard !photos.isEmpty else { return }
      model.attachPhotos(photos)
      photos = []
    }
    .fullScreenCover(isPresented: $showsCamera) {
      ComposerCamera { model.attachPhoto($0) }.ignoresSafeArea()
    }
    .composerFilePicker(isPresented: $showsFiles, model: model, isMultiple: true, onPick: model.attachFiles)
  }

  private func actions(hasRoom: Bool) -> [RycoMenuAction] {
    func action(_ source: Source, _ title: String, _ symbol: String, needsRoom: Bool = true)
      -> RycoMenuAction
    {
      RycoMenuAction(
        id: source.rawValue, title: title, systemImage: symbol,
        isDisabled: needsRoom && !hasRoom)
    }
    var actions = [action(.photos, "Photo Library", "photo.on.rectangle")]
    if UIImagePickerController.isSourceTypeAvailable(.camera) {
      actions.append(action(.camera, "Take Photo", "camera"))
    }
    actions += [
      action(.files, "Choose Files", "folder"),
      action(.command, "Commands", "slash.circle", needsRoom: false),
      action(.mention, "Mention a file", "at", needsRoom: false),
    ]
    return actions
  }

  private func open() {
    defer { next = nil }
    switch next {
    case .photos: showsPhotos = true
    case .camera: showsCamera = true
    case .files:
      let given = LaunchOptions.current.pickedFiles
      if given.isEmpty { showsFiles = true } else { model.attachFiles(given) }
    case .command: model.field.insertTrigger("/")
    case .mention: model.field.insertTrigger("@")
    case nil: break
    }
  }
}

extension View {
  func composerFilePicker(
    isPresented: Binding<Bool>, model: ComposerModel, isMultiple: Bool,
    onPick: @escaping ([URL]) -> Void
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

extension ComposerModel {
  func attachFiles(_ files: [URL]) {
    attach(
      files.map { file in
        let isImage = UTType(filenameExtension: file.pathExtension)?.conforms(to: .image) == true
        return Picked(file.lastPathComponent, isImage ? .image : .file) {
          try await $0.add(copying: file)
        }
      })
  }

  func attachPhotos(_ items: [PhotosPickerItem]) {
    attach(
      items.map { item in
        let isVideo = item.supportedContentTypes.contains { $0.conforms(to: .audiovisualContent) }
        let name = isVideo ? "video" : "photo"
        return Picked(name, isVideo ? .file : .image) { _ in
          guard let photo = try await item.loadTransferable(type: PickedMedia.self) else {
            throw AttachmentStoreError.unreadable(name: name)
          }
          return photo.file
        }
      })
  }

  func attachPhoto(_ image: UIImage) {
    attach([
      Picked("photo.jpg") { store in
        guard let data = image.jpegData(compressionQuality: 0.8) else {
          throw AttachmentStoreError.unreadable(name: "photo.jpg")
        }
        return try await store.add(data, name: "photo.jpg")
      }
    ])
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

private struct ComposerCamera: UIViewControllerRepresentable {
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
