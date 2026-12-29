/// The national and drawing character sets a program can switch to, by the byte that names them.
enum Charset {
  typealias Table = [UInt32: UInt32]

  static func isKnown(_ flag: UInt32) -> Bool { flag == 0x42 || tables[flag] != nil }
  /// Nil for US-ASCII.
  static func table(_ flag: UInt32) -> Table? { tables[flag] }

  private static let tables: [UInt32: Table] = {
    let sets: [(names: String, from: String, to: String)] = [
      ("0", "`abcdefghijklmnopqrstuvwxyz{|}~", "◆▒␉␌␍␊°±␤␋┘┐┌└┼⎺⎻─⎼⎽├┤┴┬│≤≥π≠£·"),
      ("A", "#", "£"),
      ("4", "#@[\\]{|}~", "£¾i½|¨f¼´"),
      ("C5", "[\\]^`{|}~", "ÄÖÅÜéäöåü"),
      ("R", "#@[\\]{|}~", "£à°ç§éùè¨"),
      ("Q", "@[\\]^`{|}~", "àâçêîôéùèû"),
      ("K", "@[\\]{|}~", "§ÄÖÜäöüß"),
      ("Y", "#@[\\]`{|}~", "£§°çéùàòèì"),
      ("E6", "@[\\]^`{|}~", "ÄÆØÅÜäæøåü"),
      ("Z", "#@[\\]{|}", "£§¡Ñ¿°ñç"),
      ("H7", "@[\\]^`{|}~", "ÉÄÖÅÜéäöåü"),
      ("=", "#@[\\]^_`{|}~", "ùàéçêîèôäöüû"),
    ]
    var tables: [UInt32: Table] = [:]
    for set in sets {
      let table = Table(
        uniqueKeysWithValues: zip(
          set.from.unicodeScalars.map(\.value), set.to.unicodeScalars.map(\.value)))
      for name in set.names.unicodeScalars { tables[name.value] = table }
    }
    return tables
  }()
}
