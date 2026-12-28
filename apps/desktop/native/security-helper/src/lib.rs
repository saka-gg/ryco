//! Ryco's Hub account device keys on Windows.
//!
//! The Windows counterpart of `native/macos/RycoDesktopSecurityHelper.swift`:
//! the same requests, one JSON object per line, answered in order. The P-256
//! signing key and the P-256 key that wraps the X25519 key are created inside
//! the TPM and never leave it; what the desktop stores is a blob that only this
//! TPM can load. There is no software key: without a TPM every request that
//! needs one answers `unavailable`.

pub mod agreement;
pub mod error;
pub mod protocol;
pub mod provider;
pub mod records;
pub mod signature;
#[cfg(windows)]
pub mod tpm;

#[cfg(test)]
mod software;
