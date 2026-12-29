import RycoRuntime
import SwiftUI
import Testing
import UIKit

@testable import Ryco

/// The composer's field over a core that takes its time.
@MainActor @Suite(.serialized) struct ComposerModelTests {
  private static let setup = """
    const can = (enabled) => ({ kind: "send", enabled });
    topics["composer.draft"] = {
      state: { loaded: true, text: "", revision: 1, acceptsFiles: true, freeSlots: 5 },
      lists: { attachments: [] },
    };
    topics["composer.chat"] = {
      state: {
        phase: "ready", placeholder: "", buttons: { empty: can(false), message: can(true), goal: can(true) },
        notices: [], delivery: "now", sending: false, running: false, editingQueued: false,
        handoff: null, model: null, access: null, contextUse: { percent: null, accessibilityLabel: "" }, controlsEnabled: true,
        usageLimit: null,
      },
      lists: {},
    };
    let sent = null;
    let texts = [];
    answer["composer.send"] = ({ text }, give) => { sent = { text, give }; };
    answer["composer.suggest"] = ({ text }, give) => {
      texts.push(text);
      give({ chips: [], goal: false });
    };
    // As the core does: what was sent is taken off the text that was typed on the old revision.
    answer["composer.setDraft"] = ({ text, revision }, give) =>
      give(revision === 1 && done ? { text: text.replace("Hello", ""), revision: 2 } : { text, revision });
    let done = false;
    const copied = [];
    answer["composer.beginAttachments"] = ({ files }, give) => give({ ids: files.map(({ name }) => name) });
    answer["composer.finishAttachment"] = ({ id }, give) => { copied.push(id); give({ done: true }); };
    answer["composer.removeAttachment"] = (_, give) => give({ done: true });
    """

  private let window: TestWindow

  init() throws { window = try TestWindow(Color.clear) }

  private func composer() async throws -> (ScriptedCore, ComposerModel, ComposerTextView) {
    let script = try ScriptedCore(Self.setup)
    await script.core.start()
    let model = ComposerModel(core: script.core, environmentId: "e", threadId: "t")
    let view = ComposerTextView()
    window.window.addSubview(view)
    model.field.attach(view)
    view.becomeFirstResponder()
    try await eventually("The draft never came.") {
      model.draftDidChange()
      return model.draft.state != nil && model.chat.state != nil
    }
    model.draftDidChange()
    return (script, model, view)
  }

  @Test func whatIsTypedDuringASlowSendStays() async throws {
    defer { window.close() }
    let (script, model, view) = try await composer()
    view.insertText("Hello")
    model.press()
    for _ in 0..<100 where try await script.play("sent !== null") != "true" {
      try await Task.sleep(for: .milliseconds(20))
    }
    #expect(try await script.play("sent?.text") == "Hello")
    view.insertText(" and more")
    #expect(model.field.text == "Hello and more")
    #expect(!model.canPress)

    try await script.play(
      """
      done = true;
      sent.give({ outcome: "queued" });
      delta("composer.draft", {
        state: { loaded: true, text: "", revision: 2, acceptsFiles: true, freeSlots: 5 },
      });
      """)
    try await eventually("The rest of the text is not what is left.") {
      model.draftDidChange()
      return model.field.text == " and more"
    }
    #expect(view.source == " and more")
    try await eventually("The rest cannot be sent.") { model.canPress }
  }

  @Test func aSendTakesWhatAnInputMethodIsComposing() async throws {
    defer { window.close() }
    let (script, model, view) = try await composer()
    view.setMarkedText("Hello", selectedRange: NSRange(location: 5, length: 0))
    #expect(view.isComposing)
    model.press()
    #expect(!view.isComposing)
    for _ in 0..<100 where try await script.play("sent !== null") != "true" {
      try await Task.sleep(for: .milliseconds(20))
    }
    #expect(try await script.play("sent?.text") == "Hello")
  }

  @Test func removingAFileWhoseCopyHangsLetsTheNextOneIn() async throws {
    defer { window.close() }
    let (script, model, _) = try await composer()
    var isHanging = false
    model.attach([
      .init("first") { _ in
        isHanging = true
        try await Task.sleep(for: .seconds(60))
        throw CancellationError()
      },
      .init("second") { _ in throw CocoaError(.fileReadNoPermission) },
    ])
    try await eventually("Nothing was copied.") { isHanging }
    model.removeAttachment("first")
    for _ in 0..<100 where try await script.play("copied.length") == "0" {
      try await Task.sleep(for: .milliseconds(20))
    }
    #expect(try await script.play("copied.join()") == "second")
  }

  @Test func aLongTextIsAskedAboutOnceTypingPauses() async throws {
    defer { window.close() }
    let (script, _, view) = try await composer()
    view.insertText(String(repeating: "word ", count: 2000))
    for _ in 0..<10 {
      view.insertText("x")
      try await Task.sleep(for: .milliseconds(20))
    }
    try await Task.sleep(for: .milliseconds(700))
    #expect(try await script.play("JSON.stringify(texts.map(({ length }) => length).filter((length) => length > 0))") == "[10010]")
    #expect(try await script.play("texts.at(-1).endsWith('xxxxxxxxxx')") == "true")
  }
}
