import RycoDesign
import RycoRuntime
import SwiftUI

/// The form over a pull request: a comment, a reply, a review, the merge, its title and
/// description, reviewers or labels. The button at the top right is what sends it.
struct PullRequestSheet: View {
  let store: TopicStore<PullRequestsDetailTopic>
  let viewId: String

  @Environment(RycoCore.self) private var core
  @Environment(\.dynamicTypeSize) private var textSize
  /// The form stays as it was while the sheet slides away.
  @State private var last: PullRequestsSheet?
  @State private var title = PullRequestWriting()
  @State private var text = PullRequestWriting()
  @State private var start: [String] = []
  /// What the core last heard. Its own answer can be a letter behind, and then taking that letter
  /// back would look like no change.
  @State private var sent: [String] = []

  var body: some View {
    let sheet = store.state?.sheet
    NavigationStack {
      Group {
        if let shown = sheet ?? last { form(shown) } else { Color.clear }
      }
      .screenBackground()
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { RycoDismissButton(.cancel, action: close) }
      .tint(.ryco.foreground)
    }
    .interactiveDismissDisabled(hasText)
    .pullRequestQuestion(sheet == nil ? nil : store.state?.confirmation, viewId: viewId)
    .onChange(of: sheet, initial: true) { _, sheet in
      guard let sheet else { return }
      // Another form, or the same one started over: its text is the core's again.
      if last?.id != sheet.id {
        title.show(sheet.titleText ?? "")
        text.show(sheet.bodyText ?? "")
        start = [title.text, text.text]
        sent = start
      }
      last = sheet
    }
  }

  /// Written and not kept anywhere, also when it came back refused. A review is kept as it is
  /// written.
  private var hasText: Bool {
    guard let last, last.kind != .review else { return false }
    return [title.text, text.text] != start || (last.bodyText != nil && last.error != nil)
  }

  private func close() { core.send(PullRequestsCloseSheetCommand(viewId: viewId)) }

  private func form(_ sheet: PullRequestsSheet) -> some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: .ryco.x4) {
        ForEach(sheet.notes, id: \.self) { note in
          Text(note).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
        }
        if let quote = sheet.quote { PullRequestQuote(quote: quote) }
        if let error = sheet.error {
          RycoErrorBanner(error).accessibilityIdentifier("pullrequest.sheet.error")
        }
        if let adopt = sheet.adoptLabel {
          Button(adopt) { core.send(PullRequestsAdoptDraftCommand(viewId: viewId)) }
            .buttonStyle(.rycoPrimary(.compact))
        }
        if sheet.kind == .review { verdicts(sheet) } else { methods(sheet) }
        if let delete = sheet.deleteBranch { deleteBranch(delete, isBusy: sheet.busy) }
        if let confirm = sheet.confirmLabel {
          Button {
            submit(sheet)
          } label: {
            Text(confirm).multilineTextAlignment(.center).frame(maxWidth: .infinity)
          }
          .buttonStyle(.rycoPrimary(.large))
          .disabled(!sheet.canSubmit)
          .accessibilityIdentifier("pullrequest.sheet.confirm")
        }
        if sheet.titleText != nil {
          PullRequestTitleEditor(writing: title, label: sheet.titleLabel)
            .disabled(!sheet.editable)
            .onChange(of: title.text) { edit() }
        }
        if sheet.bodyText != nil {
          PullRequestTextEditor(
            prompt: sheet.bodyPlaceholder, writing: text, viewId: viewId,
            completes: sheet.kind != .review,
            startsWriting: [.comment, .reply, .lineComment].contains(sheet.kind)
          )
          .disabled(!sheet.editable)
          .onChange(of: text.text) { edit() }
        }
        if let search = sheet.search {
          PullRequestPicker(store: store, search: search, viewId: viewId)
        }
        if let discard = sheet.discardLabel {
          Button(role: .destructive) {
            core.send(PullRequestsAskCommand(viewId: viewId, about: .discardDraft))
          } label: {
            Text(discard)
              .rycoFont(.footnote, .medium)
              .foregroundStyle(.ryco.dangerForeground)
              .frame(minHeight: .ryco.touchTarget)
              .contentShape(.rect)
          }
          .accessibilityIdentifier("pullrequest.sheet.discard")
        }
      }
      .padding(.horizontal, .ryco.listInset)
      .padding(.vertical, .ryco.x4)
    }
    .scrollDismissesKeyboard(.interactively)
    .navigationTitle(sheet.title)
    .toolbar {
      // A merge has one button, which names the method.
      if !sendsBelow, sheet.confirmLabel == nil {
        ToolbarItem(placement: .topBarTrailing) {
          Button {
            submit(sheet)
          } label: {
            RycoBarLabel(sheet.submitLabel).fontWeight(.semibold)
          }
          .disabled(!sheet.canSubmit)
          .accessibilityIdentifier("pullrequest.sheet.submit")
        }
      }
    }
    .safeAreaInset(edge: .bottom, spacing: 0) {
      if sendsBelow, sheet.confirmLabel == nil { sendBelow(sheet) }
    }
    .accessibilityIdentifier("pullrequest.sheet")
  }

  /// The bar has no room for the word at the largest text sizes.
  private var sendsBelow: Bool { textSize.isAccessibilitySize }

  private func sendBelow(_ sheet: PullRequestsSheet) -> some View {
    Button {
      submit(sheet)
    } label: {
      Text(sheet.submitLabel).multilineTextAlignment(.center).frame(maxWidth: .infinity)
    }
    .buttonStyle(.rycoPrimary(.large))
    .disabled(!sheet.canSubmit)
    .accessibilityIdentifier("pullrequest.sheet.submit")
    .padding(.horizontal, .ryco.listInset)
    .padding(.vertical, .ryco.x2)
    .background(.ryco.screen)
  }

  private func edit() {
    guard let last, sent != [title.text, text.text] else { return }
    sent = [title.text, text.text]
    core.send(
      PullRequestsEditSheetCommand(
        viewId: viewId, title: last.titleText == nil ? nil : title.text,
        body: last.bodyText == nil ? nil : text.text))
  }

  private func submit(_ sheet: PullRequestsSheet) {
    core.send(
      PullRequestsSubmitSheetCommand(
        viewId: viewId, title: sheet.titleText == nil ? nil : title.text,
        body: sheet.bodyText == nil ? nil : text.text))
  }

  /// What a review says.
  private func verdicts(_ sheet: PullRequestsSheet) -> some View {
    RycoFlow(spacing: .ryco.x2) {
      ForEach(sheet.options, id: \.id) { option in
        Button {
          select(option)
        } label: {
          Text(option.label)
            .rycoFont(.footnote, .bold)
            .foregroundStyle(option.selected ? .ryco.primaryForeground : .ryco.foreground)
            .padding(.horizontal, .ryco.x4)
            .frame(minHeight: .ryco.touchTarget)
            .rycoSurface(
              option.selected ? .ryco.primary : .ryco.card,
              border: option.selected ? .ryco.primary : .ryco.border, in: .capsule)
        }
        .buttonStyle(.rycoPress)
        .disabled(option.disabled)
        .opacity(option.disabled && !option.selected ? 0.4 : 1)
        .accessibilityAddTraits(option.selected ? .isSelected : [])
        .accessibilityIdentifier("pullrequest.sheet.option.\(option.id)")
      }
    }
  }

  /// How a merge is made.
  @ViewBuilder private func methods(_ sheet: PullRequestsSheet) -> some View {
    if !sheet.options.isEmpty {
      RycoListSection {
        ForEach(sheet.options, id: \.id) { option in
          PullRequestChoiceRow(option.label, detail: option.detail, isSelected: option.selected) {
            select(option)
          }
          .disabled(option.disabled)
          .accessibilityIdentifier("pullrequest.sheet.option.\(option.id)")
        }
      }
    }
  }

  private func select(_ option: PullRequestsSheetOption) {
    core.send(PullRequestsSelectSheetOptionCommand(viewId: viewId, id: option.id))
  }

  private func deleteBranch(_ delete: PullRequestsDeleteBranch, isBusy: Bool) -> some View {
    Toggle(
      isOn: Binding {
        delete.on
      } set: {
        core.send(PullRequestsSetDeleteBranchCommand(viewId: viewId, on: $0))
      }
    ) {
      Text(delete.label).rycoFont(.body, .medium).foregroundStyle(.ryco.foreground)
    }
    .tint(.ryco.switchActive)
    .disabled(isBusy)
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x3)
    .background(.ryco.card, in: .ryco(.panel))
    .accessibilityIdentifier("pullrequest.sheet.delete-branch")
  }
}

/// The people or labels of the repository, with the chosen ones checked.
private struct PullRequestPicker: View {
  let store: TopicStore<PullRequestsDetailTopic>
  let search: PullRequestsSheetSearch
  let viewId: String

  @Environment(RycoCore.self) private var core
  @State private var query = ""

  var body: some View {
    RycoSearchField(search.placeholder, text: $query)
      .onChange(of: query) {
        core.send(PullRequestsSearchPickerCommand(viewId: viewId, query: query))
      }
      .accessibilityIdentifier("pullrequest.sheet.search")
    if let message = search.message {
      Text(message)
        .rycoFont(.footnote)
        .foregroundStyle(.ryco.foregroundMuted)
        .frame(maxWidth: .infinity)
        .padding(.vertical, .ryco.x8)
    }
    let rows = store.lists.picker.rows
    // Rows of the lazy stack, not a section: a repository can have hundreds of labels.
    ForEach(rows) { row in
      PullRequestChoiceRow(
        row.value.title, detail: row.value.detail, color: row.value.color,
        isSelected: row.value.selected
      ) { core.send(PullRequestsTogglePickedCommand(viewId: viewId, id: row.value.id)) }
      .background(.ryco.card, in: .ryco(.card))
      .padding(.bottom, -.ryco.x2)
      .accessibilityIdentifier("pullrequest.sheet.pick.\(row.value.id)")
    }
  }
}

/// The lines a comment is about, as the diff has them.
private struct PullRequestQuote: View {
  let quote: PullRequestsQuote

  @Environment(\.rycoTypography) private var typography
  /// More would push the text out from over the keyboard.
  private static let mostLines = 6

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x1_5) {
      Text(quote.label).rycoFont(.label, .medium).foregroundStyle(.ryco.foregroundMuted)
      if !quote.kinds.isEmpty { lines }
    }
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("pullrequest.sheet.quote")
  }

  private var lines: some View {
    let all = Array(
      zip(quote.kinds, quote.text.split(separator: "\n", omittingEmptySubsequences: false)))
    let shown = Array(all.suffix(Self.mostLines))
    return VStack(alignment: .leading, spacing: 0) {
      if shown.count < all.count {
        Text(verbatim: "…").foregroundStyle(.ryco.foregroundMuted).padding(.horizontal, .ryco.x2)
      }
      ForEach(shown.indices, id: \.self) { index in
        let (kind, text) = shown[index]
        HStack(spacing: .ryco.x2) {
          Text(verbatim: kind == "+" ? "+" : kind == "-" ? "−" : " ")
          Text(verbatim: text.replacingOccurrences(of: "\t", with: "    ")).lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, .ryco.x2)
        .background(tint(kind))
      }
    }
    .rycoMono(.caption)
    .foregroundStyle(.ryco.foreground)
    .padding(.vertical, .ryco.x1)
    .background(.ryco.card)
    .clipShape(.ryco(.control))
  }

  private func tint(_ kind: Character) -> Color {
    switch kind {
    case "+": Color.ryco.diffAdd.opacity(0.12)
    case "-": Color.ryco.diffDel.opacity(0.12)
    default: .clear
    }
  }
}
