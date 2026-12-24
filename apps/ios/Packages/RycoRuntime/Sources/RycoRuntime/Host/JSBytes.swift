import Foundation
@preconcurrency import JavaScriptCore

/// Byte access through JavaScriptCore's C API; the Swift API has none.
extension JSContext {
  func arrayBuffer(byteCount: Int, _ fill: (UnsafeMutableRawBufferPointer) -> Void) -> JSValue {
    let bytes = UnsafeMutableRawBufferPointer.allocate(byteCount: max(byteCount, 1), alignment: 16)
    fill(UnsafeMutableRawBufferPointer(rebasing: bytes[0..<byteCount]))
    // JavaScript owns the bytes from here and frees them when it collects the buffer.
    let object = JSObjectMakeArrayBufferWithBytesNoCopy(
      jsGlobalContextRef, bytes.baseAddress, byteCount, { bytes, _ in bytes?.deallocate() }, nil,
      nil)
    return JSValue(jsValueRef: object, in: self)
  }

  func arrayBuffer(_ data: some DataProtocol) -> JSValue {
    arrayBuffer(byteCount: data.count) { _ = data.copyBytes(to: $0) }
  }
}

extension JSValue {
  /// The bytes of a typed array, valid only while `body` runs.
  func withTypedArrayBytes<Result>(_ body: (UnsafeMutableRawBufferPointer) -> Result) -> Result {
    let context = context.jsGlobalContextRef
    let object = JSValueToObject(context, jsValueRef, nil)
    let count = JSObjectGetTypedArrayByteLength(context, object, nil)
    guard count > 0, let start = JSObjectGetTypedArrayBytesPtr(context, object, nil) else {
      return body(UnsafeMutableRawBufferPointer(start: nil, count: 0))
    }
    let offset = JSObjectGetTypedArrayByteOffset(context, object, nil)
    return body(UnsafeMutableRawBufferPointer(start: start + offset, count: count))
  }

  /// A copy of a typed array's bytes.
  var typedArrayData: Data { withTypedArrayBytes { Data($0) } }
}
