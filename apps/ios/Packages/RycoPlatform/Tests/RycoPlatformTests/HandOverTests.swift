import Foundation
import Testing

@testable import RycoHandOver

@Suite struct HandOverTests {
  private let folder = FileManager.default.temporaryDirectory
    .appending(path: "hand-over-\(UUID().uuidString)", directoryHint: .isDirectory)

  @Test func aShareIsReadOnceItIsFinishedAndGoneOnceItIsTaken() throws {
    let inbox = ShareInbox(directory: folder)
    let draft = try inbox.begin()
    let place = draft.place(for: 0, extension: "p/n.g")
    #expect(place.stored == "file-0.png")
    try Data("image".utf8).write(to: place.url)
    #expect(inbox.read(draft.id) == nil)

    let file = SharedContent.File(name: "A shot.png", stored: place.stored, isImage: true)
    let content = SharedContent(note: "Look", texts: ["https://ryco.dev"], files: [file])
    try draft.finish(content)
    #expect(inbox.read(draft.id) == content)
    let url = try #require(inbox.url(of: file, in: draft.id))
    #expect(try Data(contentsOf: url) == Data("image".utf8))

    inbox.remove(draft.id)
    #expect(inbox.read(draft.id) == nil)
  }

  @Test func aLinkCannotNameAnotherFolder() throws {
    let inbox = ShareInbox(directory: folder)
    let draft = try inbox.begin()
    try draft.finish(SharedContent(note: "Look"))
    for id in ["", "..", "../known-chats", "unopened"] {
      #expect(inbox.read(id) == nil)
      inbox.remove(id)
    }
    #expect(inbox.read(draft.id) != nil)
    for stored in ["../x", ".", "share.json/../.."] {
      #expect(inbox.url(of: .init(name: "x", stored: stored, isImage: false), in: draft.id) == nil)
    }
  }

  @Test func whatNobodyOpenedIsDeletedAfterADay() throws {
    let inbox = ShareInbox(directory: folder)
    let draft = try inbox.begin()
    try draft.finish(SharedContent(note: "Look"))
    inbox.removeStale()
    #expect(inbox.read(draft.id) != nil)
    inbox.removeStale(now: .now.addingTimeInterval(ShareInbox.lifetime + 60))
    #expect(inbox.read(draft.id) == nil)
  }

  @Test func aShareLeftForLaterIsHandedOutOnce() throws {
    let inbox = ShareInbox(directory: folder)
    #expect(inbox.takeUnopened() == nil)
    let draft = try inbox.begin()
    inbox.leaveForLater(draft.id)
    #expect(inbox.takeUnopened() == draft.id)
    #expect(inbox.takeUnopened() == nil)
  }

  @Test func knownChatsAreReplacedAndRemoved() throws {
    let chats = KnownChats(directory: folder)
    #expect(chats.read().isEmpty)
    let chat = KnownChat(id: "a", title: "Fix the build", path: "threads/a/b")
    try chats.write([chat])
    #expect(chats.read() == [chat])
    chats.removeAll()
    #expect(chats.read().isEmpty)
  }
}
