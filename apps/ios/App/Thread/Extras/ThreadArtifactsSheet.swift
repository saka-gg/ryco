import RycoDesign
import RycoRuntime
import SwiftUI

/// The pages and files a chat's agent published, newest first.
struct ThreadArtifactsSheet: View {
  @Environment(ThreadActions.self) private var actions
  @Environment(ThreadFeedModel.self) private var feed
  @Environment(\.dismiss) private var dismiss
  /// Its own: what is on the chat's screen cannot come over this sheet.
  @State private var opened: ThreadOpened?
  @State private var shared: URL?

  var body: some View {
    NavigationStack {
      TopicReader(
        ThreadArtifactsTopic(environmentId: actions.environmentId, threadId: actions.threadId)
      ) { store, state in
        let artifacts = store.lists.artifacts.rows
        ScrollView {
          LazyVStack(alignment: .leading, spacing: .ryco.x2) {
            if artifacts.isEmpty, !state.older.loading {
              RycoEmptyState(actions.words.noArtifacts, detail: state.emptyLabel, variant: .plain)
                .frame(maxWidth: .infinity)
                .padding(.vertical, .ryco.x8)
            }
            ForEach(artifacts) { ArtifactRow(artifact: $0.value, press: open, choose: choose) }
            if state.older.available {
              Button(state.older.label) { actions.loadOlderArtifacts() }
                .rycoFont(.label)
                .foregroundStyle(.ryco.foregroundMuted)
                .buttonStyle(.rycoPress)
                .frame(maxWidth: .infinity, minHeight: 44)
                .disabled(state.older.loading)
                .accessibilityIdentifier("thread.artifacts.older")
            }
          }
          .padding(.ryco.x4)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(Color.ryco.screen)
      .navigationTitle(actions.words.artifacts)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { RycoDismissButton(.close) { dismiss() } }
    }
    .threadViewer($opened)
    .threadShare($shared)
  }

  private func open(_ artifact: ThreadArtifact) {
    let (attachment, messageId) = (artifact.attachment, artifact.messageId)
    if let viewer = ThreadOpened(attachment, of: messageId) {
      opened = viewer
    } else {
      Task {
        if let file = await actions.readable(attachment, of: messageId) {
          opened = ThreadOpened(file: file, attachment, of: messageId)
        }
      }
    }
  }

  private func choose(_ choice: ArtifactRow.Choice, _ artifact: ThreadArtifact) {
    switch choice {
    case .share:
      Task { shared = await actions.readable(artifact.attachment, of: artifact.messageId) }
    case .showInChat:
      dismiss()
      Task {
        if let row = await actions.row(showing: artifact.messageId) { feed.show(row: row) }
      }
    }
  }
}

private struct ArtifactRow: View {
  enum Choice { case share, showInChat }

  let artifact: ThreadArtifact
  let press: (ThreadArtifact) -> Void
  let choose: (Choice, ThreadArtifact) -> Void

  @Environment(ThreadActions.self) private var actions
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.dynamicTypeSize) private var typeSize
  @State private var thumbnail: UIImage?

  var body: some View {
    HStack(spacing: 0) {
      Button {
        press(artifact)
      } label: {
        HStack(spacing: .ryco.x3) {
          if !typeSize.isAccessibilitySize { picture }
          VStack(alignment: .leading, spacing: .ryco.x0_5) {
            Text(artifact.title).rycoFont(.body, .medium).foregroundStyle(.ryco.foreground)
              .lineLimit(2)
            Text(artifact.detail).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
              .lineLimit(2)
          }
          .multilineTextAlignment(.leading)
          .frame(maxWidth: .infinity, alignment: .leading)
        }
        .contentShape(.rect)
      }
      .buttonStyle(.rycoPress)
      .accessibilityElement(children: .combine)
      .accessibilityIdentifier("thread.artifact")
      Menu {
        Button(actions.words.shareOrSave, systemImage: "square.and.arrow.up") {
          choose(.share, artifact)
        }
        Button(actions.words.showInChat, systemImage: "text.bubble") {
          choose(.showInChat, artifact)
        }
      } label: {
        RycoSymbol("ellipsis", size: 15).foregroundStyle(.ryco.iconMuted)
          .frame(width: 44, height: 44)
          .contentShape(.rect)
      }
      .accessibilityLabel(artifact.moreLabel)
    }
    .padding(.leading, .ryco.x3)
    .padding(.vertical, .ryco.x2)
    .background(.ryco.card, in: .ryco(.card))
    .task(id: colorScheme) {
      let source = colorScheme == .dark ? artifact.darkThumbnail : artifact.lightThumbnail
      thumbnail = await ThreadPicture.decode(base64: source, side: 192)
    }
  }

  private var picture: some View {
    ZStack {
      if let thumbnail {
        Image(uiImage: thumbnail).resizable().scaledToFill()
      } else {
        RycoSymbol(symbol, size: 20).foregroundStyle(.ryco.iconMuted)
      }
    }
    .frame(width: 64, height: 48)
    .background(.ryco.subtle)
    .clipShape(.ryco(.card))
    .accessibilityHidden(true)
  }

  private var symbol: String {
    switch artifact.attachment.kind {
    case .page: "globe"
    case .image: "photo"
    case .video: "play.rectangle"
    case .audio: "waveform"
    default: "doc.text"
    }
  }
}
