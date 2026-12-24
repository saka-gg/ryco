import Foundation

/// The core sends instants as ISO text, with and without fractions of a second.
enum ThreadDate {
  private static let precise = Date.ISO8601FormatStyle(includingFractionalSeconds: true)

  static func parse(_ text: String) -> Date? {
    (try? precise.parse(text)) ?? (try? Date.ISO8601FormatStyle().parse(text))
  }
}
