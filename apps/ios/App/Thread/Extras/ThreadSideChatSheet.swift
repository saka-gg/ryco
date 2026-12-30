import Observation
import RycoDesign
import RycoRuntime
import SwiftUI

/// Questions about a chat beside it. The chat stays where it is under the sheet: a swipe down goes
/// back to it, and the pill over its composer comes back here.
struct ThreadSideChatSheet: View {
  @Environment(ThreadActions.self) private var actions
  @Environment(RycoCore.self) private var core
  @State private var model: SideChatModel?

  var body: some View {
    Group {
      if let model { SideChat(model: model) } else { Color.ryco.screen }
    }
    .presentationDetents([.medium, .large])
    .presentationDragIndicator(.visible)
    .onAppear {
      model =
        model
        ?? SideChatModel(
          core: core, environmentId: actions.environmentId, threadId: actions.threadId)
    }
  }
}

/// The side chat and the text of its field, which never waits for the core.
@MainActor @Observable private final class SideChatModel {
  let store: TopicStore<ComposerSideChatTopic>
  var text = "" {
    didSet { if text != pushed { push() } }
  }
  var showsModels = false

  @ObservationIgnored private let core: RycoCore
  @ObservationIgnored private var topic: ComposerSideChatTopic { store.topic }
  /// The revision the text was typed on; nil until the core said what it has.
  @ObservationIgnored private var revision: Int?
  @ObservationIgnored private var pushed = ""
  /// The text that went out as a question, until the core has taken it from the field.
  @ObservationIgnored private var asked: String?

  init(core: RycoCore, environmentId: String, threadId: String) {
    self.core = core
    store = core.subscribe(to: .init(environmentId: environmentId, threadId: threadId))
  }

  var canAsk: Bool {
    store.state?.canAsk == true && !text.allSatisfy(\.isWhitespace)
  }

  var modelChoice: ComposerModelChoice {
    ComposerModelChoice(
      core: core, environmentId: topic.environmentId, threadId: topic.threadId, place: .sideChat,
      control: { [store] in store.state?.model }, isEnabled: { true })
  }

  /// The core replaced the text: a question went out, or came back without an answer.
  func draftDidChange() {
    guard let draft = store.state?.draft, draft.revision > revision ?? -1 else { return }
    // What was typed since the question went out goes on in the field.
    let typed = asked.flatMap { text.hasPrefix($0) ? String(text.dropFirst($0.count)) : nil } ?? ""
    // A question without an answer comes back only into a field the core believed empty. What was
    // typed at that moment stays, in the order the shared store has for the two.
    let isBehind =
      asked == nil && revision != nil && !text.isEmpty && !draft.text.isEmpty
      && draft.text != text && !draft.text.hasPrefix("\(text)\n\n")
    asked = nil
    revision = draft.revision
    pushed = draft.text
    text = isBehind ? "\(text)\n\n\(draft.text)" : draft.text + typed
  }

  private func push() {
    guard let revision else { return }
    pushed = text
    core.send(
      ComposerSetSideDraftCommand(
        environmentId: topic.environmentId, threadId: topic.threadId, text: text,
        revision: revision))
  }

  func ask() {
    guard canAsk, let revision else { return }
    asked = text
    core.send(
      ComposerAskSideQuestionCommand(
        environmentId: topic.environmentId, threadId: topic.threadId, text: text,
        revision: revision))
  }

  func stop() {
    core.send(
      ComposerStopSideQuestionCommand(
        environmentId: topic.environmentId, threadId: topic.threadId))
  }

  func clear() {
    core.send(
      ComposerClearSideChatCommand(environmentId: topic.environmentId, threadId: topic.threadId))
  }

  func settleUnsent(restore: Bool) {
    core.send(
      ComposerSettleUnsentQuestionCommand(
        environmentId: topic.environmentId, threadId: topic.threadId, restore: restore))
  }
}

private struct SideChat: View {
  @Bindable var model: SideChatModel

  @Environment(ThreadActions.self) private var actions
  @Environment(Router.self) private var router
  @Environment(\.dismiss) private var dismiss
  @FocusState private var isFocused: Bool

  var body: some View {
    let exchanges = model.store.lists.exchanges.rows
    let state = model.store.state
    NavigationStack {
      ScrollView {
        LazyVStack(alignment: .leading, spacing: .ryco.x5) {
          if exchanges.isEmpty {
            RycoEmptyState(
              actions.words.sideEmpty, detail: actions.words.sideEmptyDetail, variant: .plain
            )
            .frame(maxWidth: .infinity)
          }
          ForEach(exchanges) { Exchange(exchange: $0.value) }
        }
        .padding(.horizontal, .ryco.x4)
        .padding(.vertical, .ryco.x3)
      }
      .defaultScrollAnchor(exchanges.isEmpty ? .top : .bottom)
      .scrollBounceBehavior(.basedOnSize)
      .scrollDismissesKeyboard(.interactively)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .safeAreaInset(edge: .bottom, spacing: 0) {
        if let state { bottom(state) }
      }
      .background(Color.ryco.screen)
      .navigationTitle(actions.words.sideChat)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        RycoDismissButton(.close) { dismiss() }
        ToolbarItem(placement: .primaryAction) {
          if state?.canClear == true {
            Button(action: model.clear) { RycoBarLabel(actions.words.sideNew) }
              .accessibilityIdentifier("side.new")
          }
        }
      }
    }
    .onChange(of: model.store.state?.draft, initial: true) { model.draftDidChange() }
    // An answer names a file: that opens in the chat's place, under this sheet.
    .onChange(of: router.top.path.count) { dismiss() }
    .onAppear { if exchanges.isEmpty { isFocused = true } }
  }

  private func bottom(_ state: ComposerSideChatTopic.State) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      if let error = state.error {
        line(error).foregroundStyle(.ryco.dangerForeground).accessibilityIdentifier("side.error")
      }
      if let unsent = state.unsent { UnsentQuestion(question: unsent, settle: model.settleUnsent) }
      if let note = state.note {
        line(note).foregroundStyle(.ryco.foregroundMuted).accessibilityIdentifier("side.note")
      }
      card(state)
    }
    .padding(.horizontal, ComposerCard.sideInset)
    .padding(.vertical, .ryco.x2)
    .background(Color.ryco.screen)
  }

  private func line(_ text: String) -> some View {
    Text(text).rycoFont(.label, .medium).multilineTextAlignment(.leading)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, .ryco.x3)
  }

  private func card(_ state: ComposerSideChatTopic.State) -> some View {
    VStack(spacing: .ryco.x1) {
      TextField(
        actions.words.sideAsk, text: $model.text,
        prompt: Text(actions.words.sideAsk).foregroundStyle(.ryco.foregroundMuted), axis: .vertical
      )
      .textFieldStyle(.plain)
      .rycoFont(.body)
      .foregroundStyle(.ryco.foreground)
      .lineLimit(1...6)
      .focused($isFocused)
      .padding(.horizontal, .ryco.x3)
      .padding(.top, .ryco.x3)
      .accessibilityIdentifier("side.field")
      HStack(spacing: .ryco.x2) {
        if let control = state.model {
          ComposerModelPill(
            choice: model.modelChoice, control: control, isOpen: $model.showsModels
          )
          .accessibilityIdentifier("side.model")
        }
        Spacer(minLength: 0)
        ComposerRoundButton(
          isStop: state.pending,
          label: state.pending ? actions.words.sideStop : actions.words.sideSend
        ) {
          if state.pending { model.stop() } else { model.ask() }
        }
        .disabled(!state.pending && !model.canAsk)
        .accessibilityIdentifier(state.pending ? "side.stop" : "side.ask")
      }
      .padding([.horizontal, .bottom], .ryco.x2)
    }
    .background(.ryco.composerSurface, in: .ryco(.sheet))
    .contentShape(.ryco(.sheet))
    .onTapGesture { isFocused = true }
  }
}

/// A question that has no answer yet comes back while another is being typed: neither is lost.
private struct UnsentQuestion: View {
  let question: String
  let settle: (_ restore: Bool) -> Void
  @Environment(ThreadActions.self) private var actions

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      Text(actions.words.sideUnsent).rycoFont(.caption, .medium)
        .foregroundStyle(.ryco.foregroundMuted)
      Text(question).rycoFont(.label).lineLimit(3)
      ViewThatFits(in: .horizontal) {
        HStack(spacing: .ryco.x2) { buttons }
        VStack(alignment: .leading, spacing: .ryco.x2) { buttons }
      }
    }
    .padding(.ryco.x3)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(.ryco.subtle, in: .ryco(.card))
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("side.unsent")
  }

  @ViewBuilder private var buttons: some View {
    Button(actions.words.sideUse) { settle(true) }.buttonStyle(RycoRowActionButtonStyle())
    Button(actions.words.sideDiscard) { settle(false) }.buttonStyle(RycoRowActionButtonStyle())
  }
}

private struct Exchange: View {
  let exchange: ComposerSideExchange
  @Environment(ThreadActions.self) private var actions

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      BubbleWidth {
        Text(exchange.question)
          .rycoFont(.body)
          .textSelection(.enabled)
          .foregroundStyle(.ryco.userBubbleForeground)
          .padding(.horizontal, .ryco.x4)
          .padding(.vertical, .ryco.x3)
          .background(.ryco.userBubble, in: .ryco(.bubble))
      }
      .frame(maxWidth: .infinity, alignment: .trailing)
      .accessibilityIdentifier("side.question")
      if let answer = exchange.answer {
        ThreadText(answer)
          .frame(maxWidth: .infinity, alignment: .leading)
          .accessibilityIdentifier("side.answer")
      } else {
        HStack(spacing: .ryco.x2) {
          ProgressView().controlSize(.small).tint(.ryco.spinner)
          Text(actions.words.sideAnswering).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("side.answering")
      }
    }
  }
}
