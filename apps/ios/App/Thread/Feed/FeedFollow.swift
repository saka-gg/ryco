import CoreGraphics

/// Whether the conversation follows its end as messages arrive. The rules are those of the Expo
/// app's `threadFeedLiveFollow.ts`: only the reader's own scroll, a drag and the momentum it
/// throws, stops following. Scrolls the app makes never do. Coming back to the very end, or asking
/// for the latest message, follows again.
///
/// "The end" is the exact end and not a band near it: a flick that is released close to the end
/// and carries on upward must not follow again while the reader reads back.
struct FeedFollow: Equatable {
  enum UserScroll { case idle, dragging, momentum }

  enum Event {
    /// Jump to latest, or a send.
    case reset
    case dragBegan
    /// The finger lifted; `carriesOn` when momentum follows.
    case dragEnded(atEnd: Bool, carriesOn: Bool)
    case momentumEnded(atEnd: Bool)
    /// The list moved, for whatever reason.
    case scrolled(atEnd: Bool)
    /// The app went to a row the reader asked for.
    case leftEnd
  }

  private(set) var isFollowing = true
  private(set) var userScroll = UserScroll.idle

  mutating func handle(_ event: Event) {
    switch event {
    case .reset: self = FeedFollow()
    case .dragBegan:
      // At once: a streamed line could otherwise pull the list back between the touch and the
      // first movement.
      isFollowing = false
      userScroll = .dragging
    case .dragEnded(let atEnd, let carriesOn):
      guard userScroll == .dragging else { return }
      userScroll = carriesOn ? .momentum : .idle
      if !carriesOn { isFollowing = atEnd }
    case .momentumEnded(let atEnd):
      guard userScroll == .momentum else { return }
      userScroll = .idle
      isFollowing = atEnd
    case .scrolled(let atEnd):
      if userScroll != .idle {
        isFollowing = false
      } else if atEnd {
        isFollowing = true
      }
    case .leftEnd:
      isFollowing = false
      userScroll = .idle
    }
  }
}
