import RycoDesign
import RycoRuntime
import SwiftUI

/// The web servers a chat started on its machine, and any other address to look at in the
/// machine's browser.
struct ServersScreen: View {
  let environmentId: String
  let threadId: String

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @Environment(\.dynamicTypeSize) private var textSize
  @State private var address = ""
  @State private var check = CommandRunner()

  var body: some View {
    TopicReader(
      BrowserServersTopic(environmentId: environmentId, threadId: threadId)
    ) { store, state in
      ScrollView {
        LazyVStack(alignment: .leading, spacing: .ryco.x6) {
          if let notice = state.notice {
            Text(notice).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
              .accessibilityIdentifier("servers.notice")
          }
          if let failure = state.failure {
            RycoErrorBanner(failure).accessibilityIdentifier("servers.failure")
          }
          servers(store.lists.servers.rows, state)
          if let preview = state.preview { form(preview) }
        }
        .padding(.horizontal, .ryco.listInset)
        .padding(.vertical, .ryco.x4)
      }
      .scrollDismissesKeyboard(.interactively)
      .navigationTitle(state.title)
    }
    .navigationTitle("")
  }

  @ViewBuilder private func servers(
    _ rows: [KeyedRow<BrowserServer>], _ state: BrowserServersTopic.State
  ) -> some View {
    if !rows.isEmpty {
      RycoListSection(state.sectionTitle) {
        ForEach(rows) { row in server(row.value) }
      }
    } else if let empty = state.empty {
      RycoListSection(state.sectionTitle) {
        VStack(alignment: .leading, spacing: .ryco.x1) {
          HStack(spacing: .ryco.x2_5) {
            if empty.loading { ProgressView().tint(.ryco.spinner) }
            Text(empty.title).rycoFont(.body, .medium).foregroundStyle(.ryco.foreground)
          }
          if let detail = empty.detail {
            Text(detail).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.ryco.x4)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("servers.empty")
      }
    }
  }

  private func server(_ server: BrowserServer) -> some View {
    // Beside each other until the text leaves no room for both.
    let layout =
      textSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .trailing, spacing: 0))
      : AnyLayout(HStackLayout(spacing: 0))
    return layout {
      Button { open(server.url) } label: {
        RycoListRow(server.title, detail: server.detail) {
          if server.canPreview { RycoRowChevron() }
        }
      }
      .buttonStyle(.rycoPress(fill: .ryco.subtle, in: .rect))
      .allowsHitTesting(server.canPreview)
      .accessibilityIdentifier("servers.open.\(server.id)")
      if let label = server.stopLabel {
        Button(label, role: .destructive) {
          core.send(
            BrowserStopServerCommand(
              environmentId: environmentId, threadId: threadId, id: server.id))
        }
        .buttonStyle(.rycoRowAction)
        .disabled(!server.canStop)
        .accessibilityLabel(server.stopAccessibilityLabel)
        .accessibilityIdentifier("servers.stop.\(server.id)")
        .padding(.trailing, .ryco.x3)
        .padding(.bottom, textSize.isAccessibilitySize ? .ryco.x3 : 0)
      }
    }
  }

  private func form(_ preview: BrowserPreviewForm) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      Text(preview.title)
        .rycoFont(size: 13, .medium)
        .foregroundStyle(.ryco.foregroundMuted)
        .accessibilityAddTraits(.isHeader)
        .padding(.horizontal, .ryco.x2)
      RycoTextField(preview.placeholder, text: $address)
        .keyboardType(.URL)
        .textContentType(.URL)
        .autocorrectionDisabled()
        .textInputAutocapitalization(.never)
        .submitLabel(.go)
        .onSubmit(submit)
        .accessibilityLabel(preview.fieldLabel)
        .accessibilityIdentifier("servers.address")
      if let error = check.error {
        RycoErrorBanner(error).accessibilityIdentifier("servers.address.error")
      }
      Button(preview.actionLabel, action: submit)
        .buttonStyle(.rycoDecision(isPrimary: true))
        .disabled(address.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        .accessibilityIdentifier("servers.preview")
      Text(preview.footnote)
        .rycoFont(size: 12, lineHeight: 16)
        .foregroundStyle(.ryco.foregroundMuted)
        .padding(.horizontal, .ryco.x2)
    }
  }

  private func submit() {
    check.run(BrowserCheckAddressCommand(text: address), on: core, taking: { open($0.url) })
  }

  private func open(_ url: String) {
    router.openOverSheets(
      ThreadBrowserRoute(environmentId: environmentId, threadId: threadId, url: url, tabId: nil))
  }
}
