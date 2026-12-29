import RycoDesign
import SwiftUI

struct ShareView: View {
  @Bindable var model: ShareModel

  var body: some View {
    NavigationStack {
      content
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.ryco.screen.ignoresSafeArea())
        .navigationTitle("New chat")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            // As the app closes its sheets; a word would not fit the bar at the largest text.
            Button {
              model.cancel()
            } label: {
              Image(systemName: model.phase == .saved ? "checkmark" : "xmark")
                // The bar does not grow with the text, so the symbol must not leave it.
                .font(.system(size: 17, weight: .medium))
            }
            .accessibilityLabel(model.phase == .saved ? "Done" : "Cancel")
            // The app has it already.
            .disabled(model.isOpening)
            .accessibilityIdentifier("share.close")
          }
        }
    }
    .rycoRoot()
  }

  @ViewBuilder private var content: some View {
    switch model.phase {
    case .reading:
      ProgressView().controlSize(.large).accessibilityLabel("Reading what you share")
    case .ready: ShareForm(model: model)
    case .empty:
      message(
        String(localized: "This cannot be shared with Ryco"),
        String(localized: "Ryco takes text, links, images and files."))
    case .notSaved:
      message(
        String(localized: "It could not be saved"),
        String(localized: "Free some space on this iPhone, then share it again."))
    case .saved:
      message(
        String(localized: "Open Ryco to go on"),
        String(localized: "It is saved on this iPhone and waits there for a day."))
    }
  }

  private func message(_ title: String, _ detail: String) -> some View {
    ScrollView { RycoEmptyState(title, detail: detail, variant: .plain) }
      .scrollBounceBehavior(.basedOnSize)
  }
}

private struct ShareForm: View {
  @Bindable var model: ShareModel
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: .ryco.x4) {
        RycoTextField(String(localized: "Add a note"), text: $model.note, axis: .vertical)
          .lineLimit(1...6)
          .accessibilityIdentifier("share.note")
        if !images.isEmpty { ShareImages(images: images) }
        ForEach(others) { ShareRow(item: $0) }
        // Below the button it would leave no room for what is shared.
        if textSize.isAccessibilitySize { explanation }
      }
      .padding(.horizontal, .ryco.pageInset)
      .padding(.vertical, .ryco.x4)
    }
    .scrollDismissesKeyboard(.interactively)
    .safeAreaInset(edge: .bottom, spacing: 0) {
      VStack(spacing: .ryco.x2) {
        Button {
          model.start()
        } label: {
          // Keeps its height while the app opens.
          Text("Start a chat")
            .lineLimit(1)
            .minimumScaleFactor(0.5)
            .opacity(model.isOpening ? 0 : 1)
            .overlay { if model.isOpening { ProgressView().tint(.ryco.primaryForeground) } }
        }
        .buttonStyle(.rycoPrimary(.large))
        .disabled(model.isOpening)
        .accessibilityIdentifier("share.start")
        if !textSize.isAccessibilitySize { explanation.multilineTextAlignment(.center) }
      }
      .padding(.horizontal, .ryco.pageInset)
      .padding(.vertical, .ryco.x3)
      .background(Color.ryco.screen.ignoresSafeArea(edges: .bottom))
    }
  }

  private var explanation: some View {
    Text("Ryco opens with this filled in. You choose where it runs and send it.")
      .rycoFont(.caption)
      .foregroundStyle(.ryco.foregroundMuted)
  }

  private var images: [ShareModel.Item] {
    model.items.filter { if case .image = $0 { true } else { false } }
  }
  private var others: [ShareModel.Item] {
    model.items.filter { if case .image = $0 { false } else { true } }
  }
}

private struct ShareImages: View {
  let images: [ShareModel.Item]

  var body: some View {
    ScrollView(.horizontal) {
      HStack(spacing: .ryco.x2) {
        ForEach(images) { item in
          if case .image(_, let name, let preview) = item {
            thumbnail(preview)
              .accessibilityElement()
              .accessibilityLabel(name)
              .accessibilityAddTraits(.isImage)
          }
        }
      }
    }
    .scrollIndicators(.hidden)
    .scrollClipDisabled()
  }

  /// One image has the room to be recognized; of several, each is a tile.
  private var side: CGFloat { images.count == 1 ? 180 : 112 }

  private func thumbnail(_ preview: UIImage?) -> some View {
    Color.ryco.subtle
      .frame(width: side, height: side)
      .overlay {
        if let preview {
          Image(uiImage: preview).resizable().scaledToFill()
        } else {
          Image(systemName: "photo").font(.title2).foregroundStyle(.ryco.iconMuted)
        }
      }
      .clipShape(.ryco(.card))
      .overlay { RoundedRectangle.ryco(.card).stroke(.ryco.border) }
  }
}

private struct ShareRow: View {
  let item: ShareModel.Item
  /// Grows with the text beside it.
  @ScaledMetric private var symbolWidth = 24

  var body: some View {
    HStack(alignment: .top, spacing: .ryco.x3) {
      Image(systemName: symbol)
        .foregroundStyle(.ryco.icon)
        .frame(width: symbolWidth)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: .ryco.x0_5) {
        Text(title)
          .rycoFont(.footnote, isText ? .regular : .medium)
          .foregroundStyle(.ryco.foreground)
          .lineLimit(isText ? 8 : 2)
        if let detail {
          Text(detail)
            .rycoFont(.caption)
            .foregroundStyle(.ryco.foregroundMuted)
            .lineLimit(2)
        }
      }
      Spacer(minLength: 0)
    }
    .rycoCard()
    .accessibilityElement(children: .combine)
  }

  private var isText: Bool { if case .text = item { true } else { false } }

  private var symbol: String {
    switch item {
    case .text: "text.quote"
    case .link: "link"
    case .image: "photo"
    case .file(_, _, _, let isVideo): isVideo ? "film" : "doc"
    }
  }

  private var title: String {
    switch item {
    case .text(_, let text): text
    case .link(_, let url, let title): title ?? url.host() ?? url.absoluteString
    case .image(_, let name, _), .file(_, let name, _, _): name
    }
  }

  private var detail: String? {
    switch item {
    case .link(_, let url, _): url.absoluteString
    case .file(_, _, let detail, _): detail
    case .text, .image: nil
    }
  }
}
