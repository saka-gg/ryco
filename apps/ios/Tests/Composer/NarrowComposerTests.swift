import RycoDesign
import RycoRuntime
import SwiftUI
import Testing
import UIKit

@testable import Ryco

/// The card on the narrowest screen iOS 18 has: a small phone with a zoomed display, 320 pt.
@MainActor @Suite(.serialized) struct NarrowComposerTests {
  private static let setup = """
    const can = (enabled) => ({ kind: "send", enabled });
    topics["composer.draft"] = {
      state: { loaded: true, text: "", revision: 1, acceptsFiles: true, freeSlots: 5 },
      lists: { attachments: [] },
    };
    topics["composer.chat"] = {
      state: {
        phase: "ready", placeholder: "Message", buttons: { empty: can(false), message: can(true), goal: can(true) },
        notices: [], delivery: "now", sending: false, running: false, editingQueued: false, handoff: null,
        model: {
          tab: "a", label: "Claude Opus 4.6 Thinking", provider: "claudeAgent", accessibilityLabel: "Model",
          effort: { label: "Extra High", tone: "xhigh" }, speed: "fast", speedNotice: null,
          contextWindow: "1M", dial: null, options: [],
        },
        access: { label: "Full access", caution: true, symbol: "lock", accessibilityLabel: "Access", mode: [], access: [], tokens: [] },
        contextUse: { percent: 42, accessibilityLabel: "Context window 42%" }, controlsEnabled: true, usageLimit: null,
      },
      lists: {},
    };
    const labels = { start: "Dictate", startHint: "", finish: "Finish", cancel: "Cancel", dismiss: "Dismiss" };
    const dictation = (phase, message) => ({
      state: { phase, run: null, draft: null, message, settingsLabel: null, labels }, lists: {},
    });
    topics["voice.dictation"] = dictation("PHASE", "Wird vorbereitet …");
    """

  @Test(
    arguments: [(false, "idle"), (true, "idle"), (false, "preparing"), (false, "listening")],
    [DynamicTypeSize.large, .accessibility5])
  func itsControlsFit(_ kind: (startsChat: Bool, phase: String), size: DynamicTypeSize) async throws {
    let script = try ScriptedCore(Self.setup.replacing("PHASE", with: kind.phase))
    await script.core.start()
    let model = ComposerModel(
      core: script.core, environmentId: "e", threadId: "t", startsChat: kind.startsChat)
    let width = 320 - 2 * ComposerCard.sideInset
    let window = try TestWindow(
      ComposerCard(model: model).frame(width: width).rycoRoot(typography: RycoTypography())
        .dynamicTypeSize(size))
    defer { window.close() }
    try await eventually("The topics never came.") {
      model.chat.state != nil && model.dictation.store.state != nil
    }
    model.dictation.follow()
    let footer = UIHostingController(
      rootView: ComposerFooter(model: model).rycoRoot(typography: RycoTypography())
        .dynamicTypeSize(size))
    #expect(footer.sizeThatFits(in: CGSize(width: width, height: 200)).width <= width)
  }
}
