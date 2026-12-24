#if DEBUG
  import RycoDesign
  import SwiftUI

  /// The gallery of RycoDesign, in development builds only: this button in
  /// Settings, or the link `ryco-native://debug/design` from anywhere.
  struct DesignGalleryButton: ToolbarContent {
    @Environment(AppModel.self) private var model

    var body: some ToolbarContent {
      ToolbarItem(placement: .topBarTrailing) {
        Button("Design gallery", systemImage: "paintpalette") { model.showsDesignGallery = true }
          .accessibilityIdentifier("debug.design")
      }
    }
  }

  struct DesignGalleryCover: ViewModifier {
    static func isLink(_ url: URL) -> Bool { url.host() == "debug" && url.path() == "/design" }

    @Bindable var model: AppModel

    func body(content: Content) -> some View {
      content.fullScreenCover(isPresented: $model.showsDesignGallery) {
        NavigationStack {
          RycoDesignGallery()
            .toolbar {
              ToolbarItem(placement: .cancellationAction) {
                Button("Close", systemImage: "xmark") { model.showsDesignGallery = false }
                  .accessibilityIdentifier("shell.close")
              }
            }
        }
      }
    }
  }
#endif
