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
    for id in ["", "..", "../known-chats"] {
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

  @Test func everyFinishedShareWaitsUntilItIsTaken() throws {
    let inbox = ShareInbox(directory: folder)
    #expect(inbox.waiting().isEmpty)
    let first = try inbox.begin()
    #expect(inbox.waiting().isEmpty)
    try first.finish(SharedContent(note: "First"))
    let second = try inbox.begin()
    try second.finish(SharedContent(note: "Second"))
    #expect(inbox.waiting() == [first.id, second.id])
    inbox.remove(first.id)
    #expect(inbox.waiting() == [second.id])
    #expect(inbox.waiting(now: .now.addingTimeInterval(ShareInbox.lifetime + 60)).isEmpty)
  }

  @Test func whatWasNeverFinishedIsDeletedAfterAnHour() throws {
    let inbox = ShareInbox(directory: folder)
    let closed = try inbox.begin()
    let finished = try inbox.begin()
    try finished.finish(SharedContent(note: "Look"))
    inbox.removeStale(now: .now.addingTimeInterval(2 * 60 * 60))
    #expect(!FileManager.default.fileExists(atPath: closed.folder.path))
    #expect(inbox.waiting() == [finished.id])
  }

  @Test func aLinkNamesItsShare() throws {
    let link = try #require(URL(string: "ryco-native://\(ShareInbox.path(of: "abc"))"))
    #expect(ShareInbox.id(in: link) == "abc")
    for other in ["ryco-native://tasks/new", "ryco-native://tasks/new?share=", "ryco-native://search?share=abc"] {
      #expect(ShareInbox.id(in: try #require(URL(string: other))) == nil)
    }
  }

  @Test func knownChatsAreReplacedAndRemoved() throws {
    let chats = KnownChats(directory: folder)
    #expect(chats.read().isEmpty)
    let chat = KnownChat(id: "a", environmentId: "m", title: "Fix the build", path: "threads/a/b")
    try chats.write([chat])
    #expect(chats.read() == [chat])
    chats.keepOnly(["m", "other"])
    #expect(chats.read() == [chat])
    chats.keepOnly(["other"])
    #expect(chats.read().isEmpty)
    try chats.write([chat])
    chats.removeAll()
    #expect(chats.read().isEmpty)
  }
}
