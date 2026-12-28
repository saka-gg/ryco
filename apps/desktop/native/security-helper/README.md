# Ryco's security helper for Windows

Keeps the device keys of a Hub account in the PC's TPM. The macOS counterpart is
`../macos/RycoDesktopSecurityHelper.swift` over the Secure Enclave; both answer the same requests
from `apps/desktop/src/nativeSecurityHelper.ts`, one JSON object per line.

| Request             | Answer                                                                        |
| ------------------- | ----------------------------------------------------------------------------- |
| `hardware.check`    | whether there is a usable TPM (Windows only, makes no key)                    |
| `signing.create`    | a new P-256 key in the TPM: its public key and the record that loads it again |
| `signing.inspect`   | its public key                                                                |
| `signing.sign`      | an ECDSA signature (DER) over a payload's SHA-256                             |
| `agreement.create`  | a new X25519 key, sealed under a second P-256 key in the TPM                  |
| `agreement.inspect` | its public key                                                                |
| `agreement.borrow`  | the X25519 key itself, for one handshake                                      |

A failure answers `unavailable` (no usable TPM), `key_lost` (the TPM works and no longer knows this
key: it was cleared or replaced), `operation_failed` or `invalid_request`, and nothing else.

- Keys are made without a name, so Windows stores nothing. The record holds the key as the TPM wrapped
  it, loads on this PC only, and is kept by the desktop under Windows' own data protection.
- There is no software key. A PC without a TPM 2.0 cannot sign in to an account; its Ryco can still be
  added to one with a code.
- Everything but `src/tpm.rs` runs on any system: `cargo test` uses keys in memory there. On Windows
  the same command also makes the CNG calls against the software provider, and against the TPM where
  there is one.

`scripts/build-native-security-helper.mjs` builds it, on Windows only.
