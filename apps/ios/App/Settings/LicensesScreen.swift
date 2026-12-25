import RycoDesign
import RycoRuntime
import SwiftUI

/// Every third-party part of the app, searchable by name, version or license. The build puts the
/// list into the app (`scripts/embed-core.sh`); the core has the words around it.
struct LicensesScreen: View {
  @State private var query = ""

  var body: some View {
    TopicReader(SettingsLicenseTextsTopic()) { _, texts in
      Group {
        if let licenses = License.all { list(licenses, texts) } else { Unavailable(texts: texts) }
      }
      .navigationTitle(texts.title)
    }
  }

  private func list(_ licenses: [License], _ texts: SettingsLicenseTextsTopic.State) -> some View {
    let shown = licenses.filter { $0.matches(query) }
    return ScrollView {
      VStack(alignment: .leading, spacing: .ryco.x3) {
        RycoSearchField(texts.searchPlaceholder, text: $query)
          .accessibilityLabel(texts.searchLabel)
          .accessibilityIdentifier("licenses.search")
        Text(texts.intro)
          .rycoFont(size: 12, lineHeight: 16)
          .foregroundStyle(.ryco.foregroundMuted)
          .padding(.horizontal, .ryco.x2)
        if shown.isEmpty {
          RycoEmptyState(texts.noMatch, detail: texts.noMatchDetail, variant: .plain)
            .padding(.top, .ryco.x10)
        } else {
          RycoListSection {
            ForEach(shown) { license in
              RouteLink(SettingsOpenSourceLicenseRoute(entryKey: license.id)) {
                RycoListRow(license.name, detail: license.license, value: license.version) {
                  RycoRowChevron()
                }
              }
              .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
              .accessibilityIdentifier("licenses.entry.\(license.name)")
            }
          }
        }
      }
      .padding(.horizontal, .ryco.listInset)
      .padding(.top, .ryco.x3)
      .padding(.bottom, .ryco.x10)
    }
    .scrollDismissesKeyboard(.immediately)
  }
}

/// One part's license: its name, version and license, where it is from, then the notice.
struct LicenseScreen: View {
  let entryKey: String

  @Environment(\.openURL) private var openURL

  var body: some View {
    TopicReader(SettingsLicenseTextsTopic()) { _, texts in
      if let license = License.all?.first(where: { $0.id == entryKey }) {
        notice(license, texts)
      } else {
        Unavailable(texts: texts)
      }
    }
  }

  private func notice(_ license: License, _ texts: SettingsLicenseTextsTopic.State) -> some View {
    ScrollView {
      VStack(alignment: .leading, spacing: .ryco.x4) {
        VStack(alignment: .leading, spacing: .ryco.x1_5) {
          Text(license.name)
            .rycoFont(.largeTitle, .bold)
            .foregroundStyle(.ryco.foreground)
            .accessibilityAddTraits(.isHeader)
          Text([license.version, license.license].compactMap { $0 }.joined(separator: " · "))
            .rycoFont(size: 15, lineHeight: 20)
            .foregroundStyle(.ryco.foregroundMuted)
          if let url = license.sourceUrl {
            Button {
              openURL(url)
            } label: {
              HStack(spacing: .ryco.x1_5) {
                Text(texts.source).rycoFont(size: 15, .medium)
                RycoSymbol("arrow.up.right", size: 13, weight: .semibold)
              }
              .foregroundStyle(.ryco.accent)
              .frame(minHeight: .ryco.touchTarget)
              .contentShape(.rect)
            }
            .buttonStyle(.rycoPress)
            .accessibilityHint(texts.sourceHint)
          }
        }
        .padding(.horizontal, .ryco.x2)
        Text(license.notice)
          .rycoMono(.label)
          .foregroundStyle(.ryco.foreground)
          .textSelection(.enabled)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.ryco.x4)
          .background(.ryco.card, in: .ryco(.panel))
          .accessibilityIdentifier("licenses.notice")
      }
      .padding(.horizontal, .ryco.listInset)
      .padding(.top, .ryco.x3)
      .padding(.bottom, .ryco.x10)
    }
  }
}

private struct Unavailable: View {
  let texts: SettingsLicenseTextsTopic.State

  var body: some View {
    RycoEmptyState(texts.unavailable, detail: texts.unavailableDetail, variant: .plain)
  }
}

struct License: Identifiable {
  let name: String
  let version: String?
  let license: String
  let sourceUrl: URL?
  let notice: String

  var id: String { "\(name)@\(version ?? "")" }

  /// Every word of the query is in the name, the version or the license.
  func matches(_ query: String) -> Bool {
    query.split(whereSeparator: \.isWhitespace).allSatisfy { word in
      [name, version ?? "", license].contains { $0.localizedCaseInsensitiveContains(word) }
    }
  }

  /// Read when a screen first asks for it; nil when the build left the list out.
  static let all: [License]? = Bundle.main.url(forResource: "licenses", withExtension: "json")
    .flatMap { try? Data(contentsOf: $0) }
    .flatMap { read($0) }

  /// The list as `packages/shared/src/thirdPartyLicenses.ts` encodes it: parts with the same
  /// notice share one text.
  static func read(_ data: Data) -> [License]? {
    struct Manifest: Decodable {
      struct Entry: Decodable {
        let name: String
        let version: String?
        let license: String
        let sourceUrl: URL?
        let notice: Int
      }
      let schemaVersion: Int
      let notices: [String]
      let entries: [Entry]
    }
    guard let manifest = try? JSONDecoder().decode(Manifest.self, from: data),
      manifest.schemaVersion == 1,
      manifest.entries.allSatisfy({ manifest.notices.indices.contains($0.notice) })
    else { return nil }
    return manifest.entries.map {
      License(
        name: $0.name, version: $0.version, license: $0.license, sourceUrl: $0.sourceUrl,
        notice: manifest.notices[$0.notice])
    }
  }
}
