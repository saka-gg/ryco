//! Ryco's Hub account device keys on Windows.
//!
//! The Windows counterpart of `native/macos/RycoDesktopSecurityHelper.swift`:
//! the same requests, one JSON object per line, answered in order. The P-256
//! signing key and the P-256 key that wraps the X25519 key are created inside
//! the TPM and never leave it; what the desktop stores is a blob that only this
//! TPM can load. Without a TPM every request that needs one answers
//! `unavailable`: nothing here ever takes other keys instead by itself. Started
//! with `--windows-store`, for a person who allowed that, the helper keeps the
//! same keys in Windows' own key store and says so in every answer.

pub mod agreement;
#[cfg(windows)]
mod cng;
pub mod error;
pub mod protocol;
pub mod provider;
pub mod records;
pub mod signature;
#[cfg(windows)]
pub mod tpm;
#[cfg(windows)]
pub mod windows_store;

#[cfg(test)]
mod software;
