import Foundation
import NaturalLanguage

/// Which language a reply is spoken in, piece by piece: one that quotes English in a German text
/// changes its voice for the quote, and a heading of one word is read as the rest of the reply.
public struct SpokenLanguage {
  /// Too short to tell the language of.
  private static let shortest = 24

  /// The reply's, when it could be told.
  public let main: String?
  private let others: [String]

  /// - Parameters:
  ///   - sample: how the reply begins.
  ///   - phone: the languages the person set, which a piece may be in besides the reply's own.
  public init(sample: String, phone: [String] = Locale.preferredLanguages) {
    main = Self.guess(sample, among: [], confidence: 0.6)
    others =
      phone.compactMap { identifier in
        let language = Locale.Language(identifier: identifier)
        // Chinese is told apart by its script.
        guard language.languageCode == .chinese else { return language.languageCode?.identifier }
        return language.script == .hanTraditional ? "zh-Hant" : "zh-Hans"
      } + ["en"]
  }

  public func language(of piece: String) -> String? {
    guard let main else { return Self.guess(piece, among: [], confidence: 0.6) }
    // Prose about code looks like many languages, so only likely ones count, and only clearly.
    return Self.guess(piece, among: [main] + others, confidence: 0.9) ?? main
  }

  /// What the voices of a language go by: Chinese ones by their region, not by their script.
  static func voiceLanguage(_ language: String) -> String {
    switch language {
    case "zh-Hans": "zh-CN"
    case "zh-Hant": "zh-TW"
    default: language
    }
  }

  private static func guess(
    _ text: String, among languages: [String], confidence: Double
  ) -> String? {
    guard text.count >= shortest else { return nil }
    let recognizer = NLLanguageRecognizer()
    recognizer.languageConstraints = languages.map { NLLanguage($0) }
    recognizer.processString(text)
    guard let (language, likely) = recognizer.languageHypotheses(withMaximum: 1).first,
      likely > confidence
    else { return nil }
    return language.rawValue
  }
}
