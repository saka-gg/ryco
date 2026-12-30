import RycoDesign
import RycoRuntime
import SwiftUI

/// One view of a page: what it shows, and what the core makes of what the page says. The page
/// decides nothing: it can report its height, and after the reader's tap ask to open an address or
/// to write to the chat.
@MainActor @Observable final class PageModel {
  typealias Content = ThreadReadPageCommand.Result

  /// How often the reader asked for the page.
  var attempts = 0
  private(set) var content: Content?
  @ObservationIgnored private var isMadeDark = false
  /// Why there is no page; empty when it ended by itself.
  private(set) var problem: String?
  /// As tall as the page says it is, and how wide its frame was then.
  private(set) var size: (frame: ThreadPageSize, width: CGFloat)?
  /// What the page wants to send, while the reader looks at it.
  private(set) var ask: ThreadPageAsk?
  /// How wide its frame in the conversation is. Nil over the screen, where the page has all of it.
  @ObservationIgnored var width: CGFloat?
  @ObservationIgnored let outlet = PageOutlet()
  private let isInPlace: Bool

  init(isInPlace: Bool = false) { self.isInPlace = isInPlace }

  /// This view alone: the core keeps apart what each one asks.
  @ObservationIgnored private let id = UUID().uuidString
  @ObservationIgnored private var source: (page: ThreadOpened, core: RycoCore)?
  /// It keeps this model.
  @ObservationIgnored private weak var chat: ThreadActions?

  func read(
    _ page: ThreadOpened, with core: RycoCore, in chat: ThreadActions, isDark: Bool
  ) async {
    source = (page, core)
    self.chat = chat
    guard content == nil else { return }
    problem = nil
    isMadeDark = isDark
    do {
      content = try await core.run(
        ThreadReadPageCommand(
          environmentId: chat.environmentId, threadId: chat.threadId, messageId: page.messageId,
          attachmentId: page.attachment.id, dark: isDark, inPlace: isInPlace,
          backgrounds: .init(
            dark: RycoPalette.screenHex.dark, light: RycoPalette.screenHex.light)))
    } catch {
      if !Task.isCancelled { problem = error.message }
    }
  }

  func theme(isDark: Bool) -> PageView.Theme? {
    content.map {
      PageView.Theme(
        made: isMadeDark ? $0.darkTheme : $0.lightTheme, now: isDark ? $0.darkTheme : $0.lightTheme)
    }
  }

  func giveUp() {
    content = nil
    problem = ""
  }

  func said(_ message: String, tapped: Bool, open: OpenURLAction) {
    guard let (page, core) = source, let chat else { return }
    let width = width
    Task {
      guard
        let answer = try? await core.run(
          ThreadPageSaidCommand(
            environmentId: chat.environmentId, threadId: chat.threadId, messageId: page.messageId,
            attachmentId: page.attachment.id, pageId: id, message: message, tapped: tapped,
            width: width.map(Double.init)))
      else { return }
      if let frame = answer.frame, let width { size = (frame, width) }
      if let reply = answer.reply { outlet.run(reply) }
      if let ask = answer.ask {
        self.ask = ask
        // A row of the conversation cannot show a sheet; the screen around it does.
        if isInPlace {
          if let other = chat.askingPage, other !== self, other.ask != nil {
            // One at a time, and never another one under the reader's finger. The page hears no.
            self.answer(send: false)
          } else {
            chat.askingPage = self
          }
        }
      }
      // Only the web opens, and only outside the app.
      if let url = answer.url.flatMap(URL.init(string:)),
        ["http", "https"].contains(url.scheme?.lowercased())
      {
        open(url)
      }
    }
  }

  /// The reader's answer to what the page wants to send.
  func answer(send: Bool) {
    guard let ask, let core = source?.core, let chat else { return }
    self.ask = nil
    Task {
      guard
        let answer = await core.attempt(
          ThreadAnswerPageCommand(pageId: id, askId: ask.id, send: send),
          orSay: chat.words.pageNotSent)
      else { return }
      // Before the question had been there for long enough to be read.
      self.ask = answer.ask
      if let reply = answer.reply { outlet.run(reply) }
      if let problem = answer.problem {
        CoreNotices.shared.say(chat.words.pageNotSent, detail: problem)
      }
    }
  }
}
