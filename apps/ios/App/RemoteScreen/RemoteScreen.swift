import Observation
import RycoPlatform
import RycoRuntime
import SwiftUI

/// What one remote screen shows and how the reader looks at it. It lives as long as the view: the
/// core streams for the id made up here, and to nobody once this is gone.
@MainActor @Observable final class RemoteScreen {
  let streamId = UUID().uuidString
  /// The size of the last picture, in its own pixels.
  private(set) var pictureSize: CGSize?
  /// Set by the canvas.
  var isZoomed = false
  var isTyping = false
  /// Of what stands on the keyboard while the reader types.
  var typingBarHeight: CGFloat = 0
  /// Counts requests to show the whole picture again.
  private(set) var fits = 0

  @ObservationIgnored let picture = RemotePicture()
  @ObservationIgnored private let frames: RemoteFrames

  init(frames: RemoteFrames) {
    self.frames = frames
    picture.onEvent = { [weak self] in self?.follow($0) }
    frames.connect(streamId) { [picture] kind, data in
      switch kind {
      case .videoConfig: picture.configure(data)
      case .videoKey: picture.decode(data, isKeyframe: true)
      case .videoDelta: picture.decode(data, isKeyframe: false)
      case .image: picture.show(image: data)
      case .clear: picture.clear()
      }
    }
  }

  isolated deinit { frames.disconnect(streamId) }

  /// For the screen, which tells the core.
  @ObservationIgnored var onPictureEvent: ((RemotePicture.Event) -> Void)?

  func fit() { fits += 1 }

  private func follow(_ event: RemotePicture.Event) {
    if case .drew(let width, let height) = event {
      pictureSize = CGSize(width: width, height: height)
    }
    onPictureEvent?(event)
  }
}

/// The place of a remote screen in the app. The stream runs only while this is on screen, a chat
/// hidden from others keeps its screens hidden too, and the app switcher sees nothing of them.
struct RemoteScreenStage<Content: View>: View {
  let environmentId: String
  let threadId: String
  @ViewBuilder let content: (RemoteScreen) -> Content

  @Environment(RycoCore.self) private var core
  @Environment(\.scenePhase) private var scenePhase
  @State private var screen: RemoteScreen?

  var body: some View {
    ChatPrivacyGate(environmentId: environmentId, threadId: threadId) {
      ZStack {
        Color.clear
        if let screen { content(screen) }
      }
      .onAppear { screen = screen ?? RemoteScreen(frames: core.remoteFrames) }
      .onDisappear { screen = nil }
    }
    .overlay {
      if scenePhase != .active { Color.ryco.screen.ignoresSafeArea() }
    }
  }
}
