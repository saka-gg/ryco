import Testing

@testable import Ryco

struct FeedFollowTests {
  private func follow(after events: FeedFollow.Event...) -> FeedFollow {
    var follow = FeedFollow()
    for event in events { follow.handle(event) }
    return follow
  }

  @Test func followsFromTheStart() {
    #expect(FeedFollow().isFollowing)
  }

  @Test func stopsWithTheTouchAndNotWithTheFirstMovement() {
    #expect(!follow(after: .dragBegan).isFollowing)
  }

  @Test func followsAgainWhereTheReaderLetsGoAtTheEnd() {
    #expect(follow(after: .dragBegan, .dragEnded(atEnd: true, carriesOn: false)).isFollowing)
    #expect(!follow(after: .dragBegan, .dragEnded(atEnd: false, carriesOn: false)).isFollowing)
  }

  @Test func aFlickFromTheEndGoesOnReading() {
    var follow = follow(after: .dragBegan, .dragEnded(atEnd: true, carriesOn: true))
    #expect(!follow.isFollowing)
    follow.handle(.scrolled(atEnd: true))
    #expect(!follow.isFollowing)
    follow.handle(.momentumEnded(atEnd: false))
    #expect(!follow.isFollowing)
  }

  @Test func momentumThatReachesTheEndFollows() {
    let follow = follow(
      after: .dragBegan, .dragEnded(atEnd: false, carriesOn: true), .momentumEnded(atEnd: true))
    #expect(follow.isFollowing)
  }

  @Test func theAppsOwnScrollsNeverStopIt() {
    #expect(follow(after: .scrolled(atEnd: false)).isFollowing)
  }

  @Test func leavingForAMessageStopsItUntilTheReaderComesBack() {
    var follow = follow(after: .leftEnd, .scrolled(atEnd: false))
    #expect(!follow.isFollowing)
    follow.handle(.scrolled(atEnd: true))
    #expect(follow.isFollowing)
  }

  @Test func jumpingToTheLatestWinsOverADrag() {
    var follow = follow(after: .dragBegan, .reset)
    #expect(follow.isFollowing)
    // The end of the drag it interrupted says nothing any more.
    follow.handle(.dragEnded(atEnd: false, carriesOn: false))
    #expect(follow.isFollowing)
  }
}
