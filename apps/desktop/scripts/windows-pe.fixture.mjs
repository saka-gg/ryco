// Header-only fixture: it is data, not a runnable Windows program.
export function windowsPeFixture(arch) {
  const bytes = Buffer.alloc(64 + 24 + 112);
  bytes.write("MZ", 0, "ascii");
  bytes.writeUInt32LE(64, 0x3c);
  bytes.writeUInt32LE(0x00004550, 64);
  bytes.writeUInt16LE(arch === "arm64" ? 0xaa64 : 0x8664, 68);
  bytes.writeUInt16LE(112, 84);
  bytes.writeUInt16LE(0x0002, 86);
  bytes.writeUInt16LE(0x020b, 88);
  return bytes;
}
