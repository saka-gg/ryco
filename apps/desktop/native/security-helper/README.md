# Ryco's security helper for Windows

Keeps the device keys of a Hub account in the PC's TPM or, started with `--windows-store`, in Windows'
own key store ([why, and when](../../../../docs/desktop-hub.md#without-a-security-chip)). The macOS counterpart is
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
| `key.delete`        | nothing, once Windows keeps nothing of a record's key any more                |

An answer about the signing key says where it is (`backing`: `tpm` or `windows`). A failure answers
`unavailable` (no usable TPM), `key_lost` (the TPM or the store works and no longer knows this key), `operation_failed` or `invalid_request`, and nothing else.

- A TPM's keys are made without a name, so Windows stores nothing. The record holds the key as the TPM
  wrapped it, loads on this PC only, and is kept by the desktop under Windows' own data protection.
- Windows' store keeps its keys under a random name, which is all their record holds. They cannot be
  exported, and stay until `key.delete`.
- Neither ever stands in for the other: the desktop decides once, by how it starts the helper.
- Everything but `src/cng.rs`, `src/tpm.rs` and `src/windows_store.rs` runs on any system: `cargo test`
  uses keys in memory there. On Windows the same command also makes keys in Windows' store, and in the
  TPM where there is one.

`scripts/build-native-security-helper.mjs` builds it, on Windows only.
