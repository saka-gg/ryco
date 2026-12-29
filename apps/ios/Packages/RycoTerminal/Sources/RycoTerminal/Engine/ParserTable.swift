/// The states and transitions of a VT500 parser (vt100.net/emu/dec_ansi_parser), with the choices
/// xterm.js made where that description is open, so both read a stream the same way.
enum ParserState {
  static let ground: UInt8 = 0
  static let escape: UInt8 = 1
  static let escapeIntermediate: UInt8 = 2
  static let csiEntry: UInt8 = 3
  static let csiParam: UInt8 = 4
  static let csiIntermediate: UInt8 = 5
  static let csiIgnore: UInt8 = 6
  static let ignoredString: UInt8 = 7
  static let oscString: UInt8 = 8
  static let dcsEntry: UInt8 = 9
  static let dcsParam: UInt8 = 10
  static let dcsIgnore: UInt8 = 11
  static let dcsIntermediate: UInt8 = 12
  static let dcsPassthrough: UInt8 = 13
  static let all: ClosedRange<UInt8> = 0...13
}

enum ParserAction {
  static let ignore: UInt8 = 0
  static let error: UInt8 = 1
  static let print: UInt8 = 2
  static let execute: UInt8 = 3
  static let oscStart: UInt8 = 4
  static let oscPut: UInt8 = 5
  static let oscEnd: UInt8 = 6
  static let csiDispatch: UInt8 = 7
  static let param: UInt8 = 8
  static let collect: UInt8 = 9
  static let escDispatch: UInt8 = 10
  static let clear: UInt8 = 11
  static let dcsHook: UInt8 = 12
  static let dcsPut: UInt8 = 13
  static let dcsUnhook: UInt8 = 14
}

/// The action in the high four bits, the next state in the low four; by state, then code.
struct ParserTable: Sendable {
  static let columns = 256
  /// Stands for every code from here on.
  static let printable: UInt32 = 0xA0
  static let shared = ParserTable()

  let transitions: ContiguousArray<UInt8>

  private init() {
    typealias S = ParserState
    typealias A = ParserAction
    var table = ContiguousArray<UInt8>(
      repeating: A.error << 4 | S.ground, count: (Int(S.all.upperBound) + 1) * Self.columns)
    func on(_ codes: some Sequence<Int>, in state: UInt8, _ action: UInt8, to next: UInt8) {
      for code in codes { table[Int(state) * Self.columns + code] = action << 4 | next }
    }
    let printables = 0x20..<0x7F
    let controls = Array(0..<0x18) + [0x19] + Array(0x1C..<0x20)
    let digits = 0x30..<0x3C
    let prefixes = 0x3C..<0x40
    let intermediates = 0x20..<0x30
    let finals = 0x40..<0x7F
    let delete = [0x7F]

    on(printables, in: S.ground, A.print, to: S.ground)
    for state in S.all {
      on([0x18, 0x1A, 0x99, 0x9A], in: state, A.execute, to: S.ground)
      on(0x80..<0x98, in: state, A.execute, to: S.ground)
      on([0x9C], in: state, A.ignore, to: S.ground)
      on([0x1B], in: state, A.clear, to: S.escape)
      on([0x9D], in: state, A.oscStart, to: S.oscString)
      on([0x98, 0x9E, 0x9F], in: state, A.ignore, to: S.ignoredString)
      on([0x9B], in: state, A.clear, to: S.csiEntry)
      on([0x90], in: state, A.clear, to: S.dcsEntry)
    }

    on(controls, in: S.ground, A.execute, to: S.ground)
    for state in [S.escape, S.csiEntry, S.csiParam, S.csiIntermediate, S.escapeIntermediate] {
      on(controls, in: state, A.execute, to: state)
      on(delete, in: state, A.ignore, to: state)
    }
    on(controls, in: S.csiIgnore, A.execute, to: S.csiIgnore)

    on(controls, in: S.oscString, A.ignore, to: S.oscString)
    on([0x5D], in: S.escape, A.oscStart, to: S.oscString)
    on(printables, in: S.oscString, A.oscPut, to: S.oscString)
    on(delete, in: S.oscString, A.oscPut, to: S.oscString)
    on([0x9C, 0x1B, 0x18, 0x1A, 0x07], in: S.oscString, A.oscEnd, to: S.ground)

    on([0x58, 0x5E, 0x5F], in: S.escape, A.ignore, to: S.ignoredString)
    on(printables, in: S.ignoredString, A.ignore, to: S.ignoredString)
    on(controls, in: S.ignoredString, A.ignore, to: S.ignoredString)
    on(delete, in: S.ignoredString, A.ignore, to: S.ignoredString)

    on([0x5B], in: S.escape, A.clear, to: S.csiEntry)
    on(digits, in: S.csiEntry, A.param, to: S.csiParam)
    on(prefixes, in: S.csiEntry, A.collect, to: S.csiParam)
    on(digits, in: S.csiParam, A.param, to: S.csiParam)
    on(prefixes, in: S.csiParam, A.ignore, to: S.csiIgnore)
    on(0x20..<0x40, in: S.csiIgnore, A.ignore, to: S.csiIgnore)
    on(delete, in: S.csiIgnore, A.ignore, to: S.csiIgnore)
    on(finals, in: S.csiIgnore, A.ignore, to: S.ground)
    for state in [S.csiEntry, S.csiParam, S.csiIntermediate] {
      on(finals, in: state, A.csiDispatch, to: S.ground)
      on(intermediates, in: state, A.collect, to: S.csiIntermediate)
    }
    on(0x30..<0x40, in: S.csiIntermediate, A.ignore, to: S.csiIgnore)

    on(intermediates, in: S.escape, A.collect, to: S.escapeIntermediate)
    on(intermediates, in: S.escapeIntermediate, A.collect, to: S.escapeIntermediate)
    on(0x30..<0x7F, in: S.escapeIntermediate, A.escDispatch, to: S.ground)
    on(0x30..<0x50, in: S.escape, A.escDispatch, to: S.ground)
    on(0x51..<0x58, in: S.escape, A.escDispatch, to: S.ground)
    on([0x59, 0x5A, 0x5C], in: S.escape, A.escDispatch, to: S.ground)
    on(0x60..<0x7F, in: S.escape, A.escDispatch, to: S.ground)

    on([0x50], in: S.escape, A.clear, to: S.dcsEntry)
    for state in [S.dcsEntry, S.dcsParam, S.dcsIntermediate, S.dcsIgnore] {
      on(controls, in: state, A.ignore, to: state)
      on(delete, in: state, A.ignore, to: state)
    }
    on(0x20..<0x80, in: S.dcsIgnore, A.ignore, to: S.dcsIgnore)
    on(digits, in: S.dcsEntry, A.param, to: S.dcsParam)
    on(prefixes, in: S.dcsEntry, A.collect, to: S.dcsParam)
    on(digits, in: S.dcsParam, A.param, to: S.dcsParam)
    on(prefixes, in: S.dcsParam, A.ignore, to: S.dcsIgnore)
    on(0x30..<0x40, in: S.dcsIntermediate, A.ignore, to: S.dcsIgnore)
    for state in [S.dcsEntry, S.dcsParam, S.dcsIntermediate] {
      on(intermediates, in: state, A.collect, to: S.dcsIntermediate)
      on(finals, in: state, A.dcsHook, to: S.dcsPassthrough)
    }
    on(controls, in: S.dcsPassthrough, A.dcsPut, to: S.dcsPassthrough)
    on(printables, in: S.dcsPassthrough, A.dcsPut, to: S.dcsPassthrough)
    on(delete, in: S.dcsPassthrough, A.ignore, to: S.dcsPassthrough)
    on([0x1B, 0x9C, 0x18, 0x1A], in: S.dcsPassthrough, A.dcsUnhook, to: S.ground)

    let other = [Int(Self.printable)]
    on(other, in: S.ground, A.print, to: S.ground)
    on(other, in: S.oscString, A.oscPut, to: S.oscString)
    on(other, in: S.csiIgnore, A.ignore, to: S.csiIgnore)
    on(other, in: S.dcsIgnore, A.ignore, to: S.dcsIgnore)
    on(other, in: S.dcsPassthrough, A.dcsPut, to: S.dcsPassthrough)
    transitions = table
  }
}
